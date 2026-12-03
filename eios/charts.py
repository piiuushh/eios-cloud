"""
Charts drawn with Matplotlib and embedded in the page as PNG images.

Rules: one y-axis per chart (never mix ₹ and % on one axis), at most three
series, thin lines, a light grid, and a transparent background so the chart
reads on both the light and dark page themes.
"""

import base64
import os
import tempfile
import io

os.environ.setdefault("MPLCONFIGDIR", tempfile.gettempdir())   # Vercel can only write to /tmp
import matplotlib

matplotlib.use("Agg")                     # draw to images, no window
import matplotlib.pyplot as plt           # noqa: E402
from matplotlib.ticker import FuncFormatter, MaxNLocator  # noqa: E402

COLORS = ["#2f7fe0", "#f07a3a", "#16a88a"]
TEXT = "#8a8a86"
GRID = "#8a8a8630"


def _axis_label(v, kind):
    if kind == "money":
        if abs(v) >= 1e7:
            return f"₹{v / 1e7:.1f}Cr"
        if abs(v) >= 1e5:
            return f"₹{v / 1e5:.0f}L"
        return f"₹{v / 1e3:.0f}k" if abs(v) >= 1e3 else f"₹{v:.0f}"
    if kind == "pct":
        return f"{v:.0f}%"
    return f"{v / 1e3:.1f}k" if abs(v) >= 1e4 else f"{v:.0f}"


def _to_png(fig) -> str:
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=110, transparent=True, bbox_inches="tight")
    plt.close(fig)
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def _style(ax, kind):
    for side in ("top", "right", "left"):
        ax.spines[side].set_visible(False)
    ax.spines["bottom"].set_color(GRID)
    ax.tick_params(colors=TEXT, labelsize=8, length=0)
    ax.yaxis.set_major_formatter(FuncFormatter(lambda v, _: _axis_label(v, kind)))
    if kind == "int":
        ax.yaxis.set_major_locator(MaxNLocator(integer=True))       # counts: whole-number ticks
    ax.grid(axis="y", color=GRID, linewidth=0.8)
    ax.set_axisbelow(True)


def line_chart(labels, series: dict, kind: str, dashed: tuple = ()) -> str:
    """series = {"FY27": [values...], "FY26": [...]}"""
    fig, ax = plt.subplots(figsize=(6.2, 2.7))
    for i, (name, values) in enumerate(series.items()):
        xs = [x for x, v in zip(labels, values) if v is not None]
        ys = [v for v in values if v is not None]
        ax.plot(xs, ys, color=COLORS[i % 3], linewidth=2, linestyle="--" if name in dashed else "-", label=name)
    _style(ax, kind)
    ax.set_ylim(bottom=0)
    if len(labels) > 8:
        ax.set_xticks(labels[::2])
    if len(series) > 1:
        ax.legend(frameon=False, fontsize=8, labelcolor=TEXT, loc="upper left", ncols=len(series))
    return _to_png(fig)


def bar_chart(labels, series: dict, kind: str, horizontal: bool = False) -> str:
    n = len(series)
    labels = [str(x)[:28] for x in labels]
    if horizontal:
        fig, ax = plt.subplots(figsize=(6.2, max(2.2, 0.32 * len(labels) * max(1, n * 0.7) + 0.6)))
    else:
        fig, ax = plt.subplots(figsize=(6.2, 2.7))
    width = 0.8 / n
    positions = range(len(labels))
    for i, (name, values) in enumerate(series.items()):
        offset = [p + (i - (n - 1) / 2) * width for p in positions]
        values = [v or 0 for v in values]
        if horizontal:
            ax.barh(offset, values, height=width * 0.9, color=COLORS[i % 3], label=name)
        else:
            ax.bar(offset, values, width=width * 0.9, color=COLORS[i % 3], label=name)
    _style(ax, kind)
    if horizontal:
        ax.set_yticks(list(positions), labels)
        ax.invert_yaxis()                                   # biggest at the top
        ax.xaxis.set_major_formatter(FuncFormatter(lambda v, _: _axis_label(v, kind)))
        if kind == "int":
            ax.xaxis.set_major_locator(MaxNLocator(integer=True))   # counts: whole-number ticks
        ax.grid(axis="y", visible=False)
        ax.grid(axis="x", color=GRID, linewidth=0.8)
    else:
        ax.set_xticks(list(positions), labels, rotation=0 if len(labels) <= 6 else 30, ha="center" if len(labels) <= 6 else "right")
    if n > 1:
        ax.legend(frameon=False, fontsize=8, labelcolor=TEXT, loc="lower left", bbox_to_anchor=(0, 1.0), ncols=n)
    return _to_png(fig)


def chart_for_result(columns, rows, kinds) -> str | None:
    """Pick a chart for an Ask answer: a line for months, bars for categories."""
    if len(rows) < 2 or len(rows) > 40 or len(columns) < 2 or kinds[0] != "text":
        return None
    numeric = [i for i, k in enumerate(kinds) if i > 0 and k in ("money", "int", "pct", "num")]
    if not numeric:
        return None
    unit = kinds[numeric[0]]
    same_unit = [i for i in numeric if kinds[i] == unit][:3]     # one unit per chart
    labels = [r[0] for r in rows]
    from .formatting import label            # KPI labels ("Gross margin") instead of column names
    series = {label(columns[i]): [r[i] for r in rows] for i in same_unit}
    if columns[0] in ("month", "event_month", "quarter", "year", "fy", "fy_quarter"):
        return line_chart(labels, series, unit)
    return bar_chart(labels, series, unit, horizontal=len(rows) > 6 or max(len(str(x)) for x in labels) > 12)
