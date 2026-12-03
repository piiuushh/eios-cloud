"""
Generate the dummy source files for EIOS Cloud.

The company is fictional: "Kestrel Systems", an Indian B2B firm that sells
IoT hardware, SaaS subscriptions and services. Every name and number here is
made up. What is realistic is the *mess*: each file looks the way that system
really exports data, so the cleaning step has real work to do.

    Excel          data/sources/excel/sales_register.xlsx        sales orders
    Excel          data/sources/excel/finance_opex.xlsx          budget vs actual (one column per month)
    Google Sheets  data/sources/google-sheets/hr_roster.csv      employees
    Google Sheets  data/sources/google-sheets/marketing_campaigns.csv
    AWS S3         data/sources/aws-s3/crm_opportunities.jsonl   CRM deals
    AWS S3         data/sources/aws-s3/subscriptions.csv         billing export
    Azure Blob     data/sources/azure-blob/invoices.json         ERP invoices
    Azure Blob     data/sources/azure-blob/tickets.json          support tickets

Run:  python scripts/generate_data.py
The random seed is fixed, so every run produces the same files.
"""

import csv
import json
import math
import random
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pandas as pd

AS_OF = date(2026, 12, 3)           # the "today" of the data snapshot
START = date(2024, 4, 1)            # history starts at FY25
OUT = Path(__file__).resolve().parent.parent / "data" / "sources"
rng = random.Random(20261203)

# ----------------------------------------------------------------- helpers
def pick(items):
    return rng.choice(items)

def chance(p):
    return rng.random() < p

def weighted(pairs):
    """pairs = [(value, weight), ...]"""
    values, weights = zip(*pairs)
    return rng.choices(values, weights=weights, k=1)[0]

def lognormal(median, spread=0.6):
    return median * math.exp(rng.gauss(0, spread))

def months_between(first, last):
    """Yield the first day of every month from first to last."""
    d = date(first.year, first.month, 1)
    while d <= last:
        yield d
        d = date(d.year + (d.month == 12), d.month % 12 + 1, 1)

def days_in_month(d):
    nxt = date(d.year + (d.month == 12), d.month % 12 + 1, 1)
    return (nxt - timedelta(days=1)).day

def growth(d):
    """About 22% growth a year."""
    return 1.22 ** ((d - START).days / 365)

# April..March seasonality: March is the fiscal year end, October has Diwali.
SEASON = {4: 0.95, 5: 0.9, 6: 0.92, 7: 0.95, 8: 0.97, 9: 1.0, 10: 1.12, 11: 1.08, 12: 1.05, 1: 0.98, 2: 1.05, 3: 1.45}

# ----------------------------------------------------------------- reference data
FIRST = ["Aarav", "Vivaan", "Aditya", "Arjun", "Kabir", "Rohan", "Ishaan", "Dev", "Karan", "Nikhil", "Rahul", "Siddharth",
         "Varun", "Yash", "Ananya", "Diya", "Ishita", "Kavya", "Meera", "Neha", "Priya", "Riya", "Sanya", "Tanvi", "Aditi",
         "Pooja", "Simran", "Nisha", "Farhan", "Sameer", "Arnav", "Pranav", "Harsh", "Gaurav", "Ritika", "Shreya", "Tara"]
LAST = ["Mehta", "Sharma", "Iyer", "Reddy", "Nair", "Kapoor", "Joshi", "Desai", "Kulkarni", "Batra", "Malhotra", "Sethi",
        "Rao", "Gupta", "Bose", "Pillai", "Menon", "Agarwal", "Bhatt", "Chawla", "Dutta", "Khanna", "Mishra", "Patel", "Verma"]
_used = set()

def person_name():
    while True:
        name = f"{pick(FIRST)} {pick(LAST)}"
        if name not in _used:
            _used.add(name)
            return name

REGIONS = {"North": ["Delhi", "Gurugram", "Noida", "Jaipur"], "West": ["Mumbai", "Pune", "Ahmedabad"],
           "South": ["Bengaluru", "Hyderabad", "Chennai"], "East": ["Kolkata", "Bhubaneswar"]}

CO_A = ["Arvind", "Sapphire", "Kaveri", "Orion", "Lotus", "Vertex", "Banyan", "Crest", "Indigo", "Saffron", "Granite", "Zenith",
        "Coral", "Harbor", "Summit", "Amber", "Cedar", "Monarch", "Falcon", "Quartz", "Silverline", "Trident", "Westbrook",
        "Yamuna", "Nilgiri", "Godavari", "Everest", "Sahyadri", "Deccan", "Malabar", "Konark", "Narmada", "Shivalik", "Aravalli"]
CO_B = ["Textiles", "Logistics", "Pharma", "Foods", "Engineering", "Auto Components", "Polymers", "Cold Chain", "Retail",
        "Chemicals", "Healthcare", "Electronics", "Packaging", "Agritech", "Steel", "Utilities", "Solar", "Warehousing"]
CO_C = ["Pvt Ltd", "Private Limited", "Ltd", "LLP", "Industries"]

customers = []
_seen = set()
while len(customers) < 400:
    name = f"{pick(CO_A)} {pick(CO_B)} {pick(CO_C)}"
    if name in _seen:
        continue
    _seen.add(name)
    region = weighted([("North", 30), ("West", 32), ("South", 28), ("East", 10)])
    customers.append({
        "name": name, "region": region, "city": pick(REGIONS[region]),
        "segment": weighted([("Enterprise", 18), ("Mid-Market", 37), ("SMB", 45)]),
        "first_seen": START + timedelta(days=rng.randint(-900, 950)),
    })
SEGMENT_SIZE = {"Enterprise": 3.2, "Mid-Market": 1.4, "SMB": 0.6}

# product: (category, list price, unit cost, how often it sells)
PRODUCTS = {
    "Sensor Kit S1": ("Hardware", 18500, 11200, 22),
    "Gateway Pro": ("Hardware", 64000, 41000, 14),
    "Edge Controller X": ("Hardware", 142000, 96000, 6),
    "Fleet Monitor (annual)": ("Software", 240000, 38000, 12),
    "Analytics Suite (annual)": ("Software", 410000, 52000, 6),
    "Installation & Setup": ("Services", 45000, 27000, 14),
    "AMC - Support Contract": ("Services", 96000, 42000, 10),
    "Training Workshop": ("Services", 30000, 14000, 6),
}

# ----------------------------------------------------------------- employees
DEPARTMENTS = {   # share of headcount, roles, typical CTC
    "Sales": (0.17, ["Account Executive", "Senior Account Executive", "Sales Manager"], 1400000),
    "Marketing": (0.07, ["Marketing Executive", "Growth Manager"], 1200000),
    "Engineering": (0.30, ["Software Engineer", "Senior Software Engineer", "Engineering Manager"], 2000000),
    "Product": (0.06, ["Product Manager", "Designer"], 2100000),
    "Customer Support": (0.15, ["Support Engineer", "Support Lead"], 750000),
    "Operations": (0.14, ["Field Technician", "Operations Manager"], 650000),
    "Finance": (0.06, ["Accountant", "Finance Manager"], 1100000),
    "HR": (0.05, ["HR Executive", "HR Manager"], 950000),
}
OFFICES = ["Bengaluru HQ", "Mumbai", "Gurugram", "Hyderabad", "Pune", "Remote"]
employees = []

def hire(dept, joined, name=None, role=None):
    share, roles, ctc = DEPARTMENTS[dept]
    e = {"id": f"KS{1001 + len(employees)}", "name": name or person_name(), "dept": dept, "role": role or pick(roles),
         "office": weighted([(o, 4 if o == "Bengaluru HQ" else 1.4) for o in OFFICES]), "joined": joined, "exit": None,
         "exit_type": None, "type": weighted([("Full-time", 88), ("Contract", 8), ("Intern", 4)]),
         "gender": weighted([("Male", 61), ("Female", 38), ("Non-binary", 1)]), "ctc": round(lognormal(ctc, 0.35), -3),
         "rating": None if chance(0.08) else weighted([(5, 10), (4, 34), (3, 40), (2, 12), (1, 4)]), "fixed": name is not None}
    employees.append(e)
    return e

# Sales reps and support agents appear in several systems, so they are named people.
sales_team = {"North": [], "West": [], "South": [], "East": []}
reps = []
for region, n in [("North", 5), ("West", 5), ("South", 4), ("East", 2)]:
    for i in range(n):
        r = hire("Sales", START - timedelta(days=rng.randint(60, 1400)), name=person_name(),
                 role="Sales Manager" if i == 0 else "Account Executive")
        r["region"], r["weight"] = region, 0.6 + rng.random() * 0.9
        sales_team[region].append(r)
        reps.append(r)
reps[3]["exit"], reps[3]["exit_type"] = date(2025, 9, 30), "Voluntary"    # one rep leaves...
late = hire("Sales", date(2026, 5, 4), name=person_name(), role="Account Executive")   # ...one joins
late["region"], late["weight"] = "West", 0.9
sales_team["West"].append(late)
reps.append(late)
agents = [hire("Customer Support", START - timedelta(days=rng.randint(30, 1200)), name=person_name(),
               role="Support Lead" if i == 0 else "Support Engineer") for i in range(9)]

for dept, (share, _, _) in DEPARTMENTS.items():
    missing = round(250 * share) - sum(1 for e in employees if e["dept"] == dept)
    for _ in range(missing):
        hire(dept, START - timedelta(days=rng.randint(30, 2600)))

for month in months_between(START, AS_OF):
    last_day = AS_OF.day - 1 if (month.year, month.month) == (AS_OF.year, AS_OF.month) else days_in_month(month)
    for e in employees:   # ~1.2% of people leave each month, more in April-May after appraisals
        if not e["fixed"] and not e["exit"] and e["joined"] <= month and chance(0.019 if month.month in (4, 5) else 0.0115):
            e["exit"] = date(month.year, month.month, rng.randint(1, last_day))
            e["exit_type"] = weighted([("Voluntary", 78), ("Involuntary", 22)])
    for _ in range(round(4 + 2.2 * rng.random() + (3 if month.month in (7, 8) else 0))):
        dept = weighted([(d, s[0]) for d, s in DEPARTMENTS.items()])
        hire(dept, date(month.year, month.month, rng.randint(1, last_day)))

for e in employees:
    managers = [m["name"] for m in employees if m["dept"] == e["dept"] and ("Manager" in m["role"] or "Lead" in m["role"]) and m is not e]
    e["manager"] = pick(managers) if managers else "Leadership Team"

# ----------------------------------------------------------------- sales orders
orders = []
for month in months_between(START, AS_OF):
    last_day = AS_OF.day - 1 if (month.year, month.month) == (AS_OF.year, AS_OF.month) else days_in_month(month)
    n = round(175 * SEASON[month.month] * growth(month) * last_day / days_in_month(month) * (0.92 + rng.random() * 0.16))
    for _ in range(n):
        day = date(month.year, month.month, rng.randint(1, last_day))
        cust = pick([c for c in customers if c["first_seen"] <= day] or customers)
        team = [r for r in sales_team[cust["region"]] if r["joined"] <= day and (not r["exit"] or r["exit"] >= day)]
        rep = weighted([(r, r["weight"]) for r in team]) if team else pick([r for r in reps if not r["exit"]])
        product = weighted([(p, v[3]) for p, v in PRODUCTS.items()])
        category, price, cost, _ = PRODUCTS[product]
        size = SEGMENT_SIZE[cust["segment"]]
        qty = max(1, round(lognormal(6 * size, 0.7))) if category == "Hardware" else 1 if category == "Software" else max(1, round(lognormal(1.5 * size, 0.5)))
        discount = weighted([(0, 40), (5, 25), (10, 20), (15, 10), (20, 5)]) + (5 if cust["segment"] == "Enterprise" else 0)
        age = (AS_OF - day).days
        if age < 7:
            status = weighted([("Processing", 60), ("Shipped", 35), ("Cancelled", 5)])
        elif age < 20:
            status = weighted([("Shipped", 45), ("Delivered", 48), ("Cancelled", 4), ("Processing", 3)])
        else:
            status = weighted([("Delivered", 93), ("Cancelled", 4.5), ("Returned", 2.5)])
        orders.append({"date": day, "id": f"SO-{240001 + len(orders)}", "cust": cust, "rep": rep, "product": product,
                       "category": category, "qty": qty, "price": price, "discount": discount,
                       "net": round(qty * price * (1 - discount / 100)), "cogs": qty * cost, "status": status,
                       "channel": weighted([("Direct", 62), ("Partner", 28), ("Online", 10)])})

# ----------------------------------------------------------------- opex budget vs actual
OPEX_SHARE = {"Salaries": 0.62, "Software & Tools": 0.07, "Travel": 0.05, "Marketing Programs": 0, "Facilities": 0.08,
              "Training": 0.02, "Contractors": 0.06}
opex = []
for dept, (_, _, ctc) in DEPARTMENTS.items():
    for cat, share in OPEX_SHARE.items():
        if cat == "Marketing Programs" and dept != "Marketing":
            continue
        for month in months_between(START, date(2027, 3, 1)):
            mid = month + timedelta(days=14)
            heads = sum(1 for e in employees if e["dept"] == dept and e["joined"] <= mid and (not e["exit"] or e["exit"] > mid)) or 3
            if cat == "Marketing Programs":
                base = 2800000 * growth(mid) * (1.4 if month.month in (3, 10) else 1)
            else:
                base = heads * ctc / 12 * (share / 0.62)
            budget = round(base * (1.02 if cat == "Salaries" else 1), -3)
            closed = month < date(AS_OF.year, AS_OF.month, 1)
            spread = (0.85, 0.4) if cat == "Travel" else (0.95, 0.2) if cat == "Software & Tools" else (0.93, 0.12)
            actual = round(budget * (spread[0] + rng.random() * spread[1]), -3) if closed else None
            opex.append({"dept": dept, "cat": cat, "month": month, "budget": budget, "actual": actual})

# ----------------------------------------------------------------- marketing campaigns
CHANNELS = {   # spend scale, cost per click, click-through rate, click -> lead rate
    "Google Ads": (1.0, 72, 0.021, 0.026), "LinkedIn": (1.5, 185, 0.0065, 0.032), "Meta": (0.6, 24, 0.011, 0.011),
    "Email": (0.12, 6, 0.028, 0.02), "Webinar": (0.45, 45, 0.04, 0.11), "Trade Events": (2.6, 320, 0.05, 0.16)}
CAMPAIGNS = [("Q1 Fleet Visibility", "Google Ads"), ("Cold Chain Compliance", "LinkedIn"), ("Gateway Pro Launch", "Meta"),
             ("Analytics Suite Webinars", "Webinar"), ("Customer Newsletter", "Email"), ("IndiaIoT Expo", "Trade Events"),
             ("Brand Search", "Google Ads"), ("CXO Retargeting", "LinkedIn"), ("SMB Starter Offer", "Meta")]
campaign_rows = []
week = START
while week < AS_OF:
    for name, channel in CAMPAIGNS:
        if (channel == "Trade Events" and chance(0.8)) or chance(0.08):
            continue
        scale, cpc, ctr, conv = CHANNELS[channel]
        spend = round(lognormal(85000 * scale * growth(week), 0.35), -2)
        clicks = round(spend / cpc * (0.85 + rng.random() * 0.3))
        leads = round(clicks * conv * (0.7 + rng.random() * 0.6))
        campaign_rows.append({"week": week, "name": name, "channel": channel, "spend": spend,
                              "impressions": round(clicks / ctr * (0.9 + rng.random() * 0.2)), "clicks": clicks,
                              "leads": leads, "sqls": round(leads * (0.22 + rng.random() * 0.15))})
    week += timedelta(days=7)

# ----------------------------------------------------------------- CRM opportunities
PROBABILITY = {"Prospecting": 10, "Qualification": 25, "Proposal": 50, "Negotiation": 75, "Closed Won": 100, "Closed Lost": 0}
opportunities = []
day = START
while day < AS_OF:
    weekend = day.weekday() >= 5
    for _ in range(round((1.8 + rng.random() * 2.4) * growth(day) * (0.25 if weekend else 1))):
        cust = pick(customers)
        team = [r for r in sales_team[cust["region"]] if r["joined"] <= day and (not r["exit"] or r["exit"] >= day)]
        owner = pick(team or [r for r in reps if not r["exit"]])
        product = weighted([(p, v[3]) for p, v in PRODUCTS.items()])
        cycle = round(lognormal({"Enterprise": 75, "Mid-Market": 48, "SMB": 28}[cust["segment"]], 0.45))
        age = (AS_OF - day).days
        if age > cycle:
            stage = weighted([("Closed Won", 31), ("Closed Lost", 57), ("Negotiation", 4), ("Proposal", 5), ("Qualification", 3)])
        else:
            stage = weighted([("Prospecting", 35), ("Qualification", 30), ("Proposal", 22), ("Negotiation", 13)])
        created = datetime(day.year, day.month, day.day, tzinfo=timezone.utc) + timedelta(seconds=rng.randint(4 * 3600, 13 * 3600))
        closed = created + timedelta(days=min(cycle, age)) if stage.startswith("Closed") else None
        opportunities.append({
            "opportunityId": f"OPP-{880001 + len(opportunities)}", "createdAt": created.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
            "accountName": cust["name"], "ownerName": owner["name"], "segment": cust["segment"], "region": cust["region"],
            "productInterest": product,
            "leadSource": weighted([("Google Ads", 16), ("LinkedIn", 12), ("Meta", 6), ("Webinar", 10), ("Trade Events", 8),
                                    ("Email", 6), ("Referral", 18), ("Partner", 14), ("Outbound", 10)]),
            "stage": stage, "probability": None if chance(0.04) else PROBABILITY[stage],
            "amount": None if chance(0.02) else round(lognormal(PRODUCTS[product][1] * 4 * SEGMENT_SIZE[cust["segment"]], 0.7), -3),
            "expectedCloseDate": (day + timedelta(days=cycle)).isoformat(),
            "closedAt": closed.strftime("%Y-%m-%dT%H:%M:%S.000Z") if closed else None,
            "lossReason": pick(["Price", "Chose competitor", "No budget", "No decision", "Feature gap", "Timing"]) if stage == "Closed Lost" else None,
        })
    day += timedelta(days=1)

# ----------------------------------------------------------------- subscriptions
PLANS = {"Starter": 18000, "Growth": 52000, "Enterprise": 165000}      # monthly recurring revenue in INR
CHURN = {"Starter": 0.028, "Growth": 0.014, "Enterprise": 0.006}       # chance of cancelling each month

def make_subscription(cust, start):
    if cust["segment"] == "Enterprise":
        plan = weighted([("Enterprise", 70), ("Growth", 30)])
    elif cust["segment"] == "Mid-Market":
        plan = weighted([("Growth", 65), ("Starter", 25), ("Enterprise", 10)])
    else:
        plan = weighted([("Starter", 80), ("Growth", 20)])
    cancel = None
    d = start + timedelta(days=30)
    while d < AS_OF:
        if chance(CHURN[plan]):
            cancel = d
            break
        d += timedelta(days=30)
    cycle = "Monthly" if plan == "Starter" else weighted([("Annual", 60), ("Quarterly", 25), ("Monthly", 15)])
    return {"cust": cust, "plan": plan, "mrr": round(PLANS[plan] * (0.85 + rng.random() * 0.35), -2),
            "start": start, "cancel": cancel, "cycle": cycle}

subscriptions = [make_subscription(pick(customers), START - timedelta(days=rng.randint(30, 700))) for _ in range(120)]
for o in orders:
    if o["category"] == "Software" and o["status"] != "Cancelled" and chance(0.55):
        subscriptions.append(make_subscription(o["cust"], o["date"] + timedelta(days=rng.randint(0, 10))))

# ----------------------------------------------------------------- invoices
invoices = []
for o in orders:
    if o["status"] in ("Cancelled", "Processing"):
        continue
    inv_date = o["date"] + timedelta(days=rng.randint(0, 4))
    if inv_date >= AS_OF:
        continue
    due = inv_date + timedelta(days=45 if o["cust"]["segment"] == "Enterprise" else 30)
    paid = due + timedelta(days=weighted([(-12, 24), (-3, 34), (9, 20), (25, 12), (50, 6), (95, 4)]) + rng.randint(-4, 4))
    if paid >= AS_OF or chance(0.01):
        paid = None
    amount = -o["net"] if o["status"] == "Returned" else o["net"]
    fy = inv_date.year + 1 if inv_date.month >= 4 else inv_date.year
    invoices.append({"INVOICE_NO": f"INV/{fy - 2000}/{70001 + len(invoices)}", "INVOICE_DATE": inv_date.strftime("%Y%m%d"),
                     "CUSTOMER_NAME": o["cust"]["name"].upper(), "SALES_ORDER": o["id"], "AMOUNT_EXCL_TAX": amount,
                     "GST": round(amount * 0.18), "DUE_DATE": due.strftime("%Y%m%d"),
                     "PAYMENT_DATE": paid.strftime("%Y%m%d") if paid else None, "CURRENCY": "INR", "BU": o["category"].upper()})

# ----------------------------------------------------------------- support tickets
SLA_HOURS = {"P1": 4, "P2": 12, "P3": 48, "P4": 120}
tickets = []
day = START
as_of_dt = datetime(AS_OF.year, AS_OF.month, AS_OF.day, tzinfo=timezone.utc)
while day < AS_OF:
    for _ in range(round((5 + rng.random() * 6) * growth(day) * (0.35 if day.weekday() == 6 else 1))):
        created = datetime(day.year, day.month, day.day, tzinfo=timezone.utc) + timedelta(seconds=rng.randint(3 * 3600, 15 * 3600))
        priority = weighted([("P1", 5), ("P2", 18), ("P3", 52), ("P4", 25)])
        agent = pick(agents)
        hours = lognormal(SLA_HOURS[priority] * 0.55, 0.8)
        resolved = created + timedelta(hours=hours)
        if resolved > as_of_dt:
            resolved = None
        breached = hours > SLA_HOURS[priority] if resolved else (as_of_dt - created).total_seconds() / 3600 > SLA_HOURS[priority]
        if resolved and chance(0.42):
            csat = weighted([(1, 18), (2, 22), (3, 30), (4, 20), (5, 10)]) if breached else weighted([(2, 4), (3, 14), (4, 40), (5, 42)])
        else:
            csat = None
        tickets.append({
            "TICKET_ID": f"TCK-{310001 + len(tickets)}", "CREATED_AT": created.strftime("%Y-%m-%dT%H:%M:%S.000Z"),
            "RESOLVED_AT": resolved.strftime("%Y-%m-%dT%H:%M:%S.000Z") if resolved else None,
            "CUSTOMER": pick(customers[:260])["name"], "PRIORITY": priority,
            "CATEGORY": weighted([("Device Connectivity", 26), ("Dashboard / Reports", 18), ("Billing", 10), ("Installation", 12),
                                  ("Hardware Fault", 14), ("Access & Login", 12), ("Feature Request", 8)]),
            "CHANNEL": weighted([("Email", 38), ("Phone", 24), ("Portal", 28), ("WhatsApp", 10)]),
            "ASSIGNEE": agent["name"].lower().replace(" ", ".") + "@kestrel.example",
            "STATUS": weighted([("Resolved", 30), ("Closed", 70)]) if resolved else weighted([("Open", 45), ("In Progress", 40), ("Pending Customer", 15)]),
            "FIRST_RESPONSE_MINS": round(lognormal({"P1": 12, "P2": 35, "P3": 120, "P4": 300}[priority], 0.7)),
            "CSAT": csat, "SLA_BREACHED": "Y" if breached else "N",
        })
    day += timedelta(days=1)


# ----------------------------------------------------------------- write the files, each in its system's style
def ddmmyyyy(d, sep="/"):
    return d.strftime(f"%d{sep}%m{sep}%Y")

def indian(n):
    """1234567 -> '12,34,567' (Indian digit grouping)."""
    s = str(int(n))
    if len(s) <= 3:
        return s
    head, tail = s[:-3], s[-3:]
    parts = []
    while len(head) > 2:
        parts.insert(0, head[-2:])
        head = head[:-2]
    if head:
        parts.insert(0, head)
    return ",".join(parts) + "," + tail


def write_sales_excel(path):
    rows = []
    for i, o in enumerate(orders):
        net = o["net"]
        if chance(0.02):
            net = f"₹ {indian(o['net'])}"           # amount typed as text
        elif chance(0.005):
            net = "NA"
        rep = o["rep"]["name"]
        if chance(0.06):
            rep = rep.upper() if chance(0.5) else rep + " "    # inconsistent typing
        rows.append({
            "Order Date": ddmmyyyy(o["date"], "-") if chance(0.035) else pd.Timestamp(o["date"]),   # some dates typed as text
            "Order ID": o["id"], "Customer": o["cust"]["name"], "Segment": o["cust"]["segment"], "Region": o["cust"]["region"],
            "City": o["cust"]["city"], "Product": o["product"], "Category": o["category"], "Sales Rep": rep,
            "Channel": o["channel"], "Qty": o["qty"], "Unit Price (₹)": o["price"], "Discount %": o["discount"],
            "Net Amount ": net, "COGS": o["cogs"], "Order Status": o["status"],
        })
        if i in (700, 2600):
            rows.append({})                             # blank spacer rows someone left behind
    path.parent.mkdir(parents=True, exist_ok=True)
    with pd.ExcelWriter(path, engine="openpyxl") as xl:
        pd.DataFrame(rows).to_excel(xl, sheet_name="Orders", index=False)
        pd.DataFrame({"Notes": ["Sales register - maintained by Sales Ops", "Dummy data. All names are fictional."]}).to_excel(xl, sheet_name="README", index=False)


def write_opex_excel(path):
    """Finance's favourite layout: one column per month. Easy to read, hard to query."""
    months = sorted({r["month"] for r in opex})
    labels = [m.strftime("%b-%y") for m in months]
    lines = [["Kestrel Systems - Opex tracker (INR)"], [], ["Department", "Cost Category", "Type"] + labels]
    groups = {}
    for r in opex:
        groups.setdefault((r["dept"], r["cat"]), {})[r["month"]] = r
    for (dept, cat), by_month in groups.items():
        lines.append([dept, cat, "Budget"] + [by_month[m]["budget"] if m in by_month else None for m in months])
        lines.append([dept, cat, "Actual"] + [by_month[m]["actual"] if m in by_month else None for m in months])
    with pd.ExcelWriter(path, engine="openpyxl") as xl:
        pd.DataFrame(lines).to_excel(xl, sheet_name="Opex FY25-FY27", index=False, header=False)


def write_csv(path, header, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def write_files():
    write_sales_excel(OUT / "excel" / "sales_register.xlsx")
    write_opex_excel(OUT / "excel" / "finance_opex.xlsx")

    write_csv(OUT / "google-sheets" / "hr_roster.csv",
              ["Emp ID", "Full Name", "Department", "Designation", "Location", "Date of Joining", "Exit Date", "Exit Type",
               "Employment Type", "Gender", "Reporting Manager", "Annual CTC", "Last Rating"],
              [[e["id"], e["name"], e["dept"], e["role"], e["office"], e["joined"].strftime("%d-%b-%Y"),
                e["exit"].strftime("%d-%b-%Y") if e["exit"] else "", e["exit_type"] or "", e["type"], e["gender"], e["manager"],
                indian(e["ctc"]) if chance(0.4) else int(e["ctc"]), e["rating"] if e["rating"] else "NA"] for e in employees])

    write_csv(OUT / "google-sheets" / "marketing_campaigns.csv",
              ["Week Starting", "Campaign", "Channel", "Spend (INR)", "Impressions", "Clicks", "Leads (MQL)", "SQLs"],
              [[ddmmyyyy(r["week"]), r["name"], r["channel"], f"₹{indian(r['spend'])}" if chance(0.25) else int(r["spend"]),
                r["impressions"], "" if chance(0.01) else r["clicks"], r["leads"], "NA" if chance(0.02) else r["sqls"]]
               for r in campaign_rows])

    (OUT / "aws-s3").mkdir(parents=True, exist_ok=True)
    with open(OUT / "aws-s3" / "crm_opportunities.jsonl", "w", encoding="utf-8") as f:
        for o in opportunities:
            f.write(json.dumps(o) + "\n")

    write_csv(OUT / "aws-s3" / "subscriptions.csv",
              ["subscription_id", "customer_name", "plan", "mrr_inr", "billing_cycle", "start_date", "cancelled_at", "status"],
              [[f"SUB-{5001 + i}", s["cust"]["name"], s["plan"], int(s["mrr"]), s["cycle"], s["start"].isoformat(),
                f"{s['cancel'].isoformat()} 00:00:00+00" if s["cancel"] else "", "cancelled" if s["cancel"] else "active"]
               for i, s in enumerate(subscriptions)])

    (OUT / "azure-blob").mkdir(parents=True, exist_ok=True)
    for name, rows in [("invoices", invoices), ("tickets", tickets)]:
        envelope = {"@odata.context": f"https://kestreldemo.blob.core.windows.net/$metadata#{name}",
                    "exportedAt": f"{AS_OF.isoformat()}T00:00:00.000Z", "value": rows}
        with open(OUT / "azure-blob" / f"{name}.json", "w", encoding="utf-8") as f:
            json.dump(envelope, f)

    people = [{"name": r["name"], "role": "Sales", "team": r["region"]} for r in reps] + \
             [{"name": a["name"], "role": "Support", "team": "Customer Support"} for a in agents]
    counts = {"sales": len(orders), "opex": len(opex), "employees": len(employees), "campaigns": len(campaign_rows),
              "opportunities": len(opportunities), "subscriptions": len(subscriptions), "invoices": len(invoices), "tickets": len(tickets)}
    with open(OUT / "manifest.json", "w", encoding="utf-8") as f:
        json.dump({"as_of": AS_OF.isoformat(), "company": "Kestrel Systems (fictional)", "email_domain": "kestrel.example",
                   "people": people, "counts": counts}, f, indent=2)
    print("Generated:", counts)


if __name__ == "__main__":
    write_files()
