"""
The eight data sources and how to read each one.

Each source is read in its own system's format (Excel, CSV, JSON Lines, an
OData-style JSON export) and returned *exactly as it arrives* - no cleaning
here. Cleaning happens in clean.py, so every fix is in one place.

By default the bundled dummy files under data/sources are read. To read a
real file instead, set the source's environment variable to a URL - a
published Google Sheet CSV link, a pre-signed S3 URL, an Azure SAS URL or a
hosted .xlsx. No SDKs or API keys are involved.
"""

import json
import os
import urllib.request
from io import BytesIO

import pandas as pd

from .config import DATA

SOURCES = [
    {"id": "excel-sales", "table": "sales", "team": "Sales", "system": "Microsoft Excel", "tag": "XL",
     "title": "Sales register", "file": "excel/sales_register.xlsx", "env": "EIOS_SALES_URL", "owner": "Sales operations",
     "location": "SharePoint > Sales Ops > sales_register.xlsx > 'Orders'",
     "quirks": ["Headers typed by hand ('Net Amount ', 'Unit Price (₹)')", "Some amounts typed as text: '₹ 1,23,450'",
                "Some dates typed as text", "Blank spacer rows", "Rep names in mixed case"]},
    {"id": "excel-opex", "table": "opex", "team": "Finance", "system": "Microsoft Excel", "tag": "XL",
     "title": "Opex budget vs actual", "file": "excel/finance_opex.xlsx", "env": "EIOS_OPEX_URL", "owner": "Finance",
     "location": "SharePoint > Finance > finance_opex.xlsx",
     "quirks": ["One column per month ('Apr-24'), unpivoted on load", "Title row above the header", "Budget and Actual on separate rows"]},
    {"id": "gsheets-hr", "table": "employees", "team": "People", "system": "Google Sheets", "tag": "GS",
     "title": "HR roster", "file": "google-sheets/hr_roster.csv", "env": "EIOS_HR_URL", "owner": "People operations",
     "location": "Drive > People Ops > Employee Master",
     "quirks": ["Dates like '05-Apr-2024'", "Indian digit grouping: '19,13,000'", "'NA' for missing ratings"]},
    {"id": "gsheets-campaigns", "table": "campaigns", "team": "Marketing", "system": "Google Sheets", "tag": "GS",
     "title": "Campaign tracker", "file": "google-sheets/marketing_campaigns.csv", "env": "EIOS_CAMPAIGNS_URL", "owner": "Marketing",
     "location": "Drive > Marketing > Campaign Performance",
     "quirks": ["DD/MM/YYYY dates", "Some spend cells with ₹ and commas", "Blank or 'NA' counts"]},
    {"id": "s3-crm", "table": "opportunities", "team": "Sales", "system": "AWS S3", "tag": "S3",
     "title": "CRM opportunities", "file": "aws-s3/crm_opportunities.jsonl", "env": "EIOS_CRM_URL", "owner": "CRM nightly export",
     "location": "s3://kestrel-demo-exports/crm/opportunities.jsonl",
     "quirks": ["camelCase JSON Lines", "UTC timestamps", "Missing probability/amount on some deals"]},
    {"id": "s3-billing", "table": "subscriptions", "team": "Customer Success", "system": "AWS S3", "tag": "S3",
     "title": "Subscription billing", "file": "aws-s3/subscriptions.csv", "env": "EIOS_BILLING_URL", "owner": "Billing system",
     "location": "s3://kestrel-demo-exports/billing/subscriptions.csv",
     "quirks": ["Postgres timestamps: '2026-01-05 00:00:00+00'", "Lower-case status"]},
    {"id": "azure-erp", "table": "invoices", "team": "Finance", "system": "Azure Blob", "tag": "AZ",
     "title": "ERP invoices", "file": "azure-blob/invoices.json", "env": "EIOS_INVOICES_URL", "owner": "ERP nightly export",
     "location": "https://kestreldemo.blob.core.windows.net/erp/invoices.json",
     "quirks": ["UPPER_CASE keys and customer names", "YYYYMMDD dates", "Credit notes as negative amounts"]},
    {"id": "azure-servicedesk", "table": "tickets", "team": "Support", "system": "Azure Blob", "tag": "AZ",
     "title": "Service desk tickets", "file": "azure-blob/tickets.json", "env": "EIOS_TICKETS_URL", "owner": "Service desk",
     "location": "https://kestreldemo.blob.core.windows.net/servicedesk/tickets.json",
     "quirks": ["Agent stored as an email address", "UTC timestamps", "Y/N flags"]},
]


def _read_bytes(source: dict) -> tuple[bytes, str]:
    """Return the file's bytes and whether they came from the bundled file or a live URL."""
    url = os.environ.get(source["env"])
    if url:
        with urllib.request.urlopen(url, timeout=30) as r:
            return r.read(), "live"
    return (DATA / source["file"]).read_bytes(), "bundled"


def read_raw(source: dict) -> tuple[pd.DataFrame, str, int]:
    """Read one source as-is. Returns (dataframe, mode, size in bytes)."""
    raw, mode = _read_bytes(source)
    name = source["file"]
    if source["table"] == "opex":
        # The wide finance sheet: read the raw grid, clean.py finds the header row.
        df = pd.read_excel(BytesIO(raw), header=None)
    elif name.endswith(".xlsx"):
        # Keep blank rows so the cleaning step can count and drop them.
        df = pd.read_excel(BytesIO(raw), sheet_name="Orders", dtype=object)
    elif name.endswith(".csv"):
        df = pd.read_csv(BytesIO(raw), dtype=str, keep_default_na=False)
    elif name.endswith(".jsonl"):
        df = pd.read_json(BytesIO(raw), lines=True, dtype=False)
    else:
        doc = json.loads(raw)
        df = pd.DataFrame(doc["value"] if isinstance(doc, dict) else doc)
    return df, mode, len(raw)
