// Generates the dummy source files for EIOS Cloud.
//
// The company is fictional: "Kestrel Systems", an Indian B2B firm selling IoT
// hardware, SaaS subscriptions and services. Every company, person and number
// here is made up. What is real is the *shape* of the problem: eight datasets
// spread across four systems, each with its own conventions and its own mess.
//
//   Excel          sales_register.xlsx          sales orders (line level)
//   Excel          finance_opex.xlsx            budget vs actual, WIDE month columns
//   Google Sheets  hr_roster.csv                employee master
//   Google Sheets  marketing_campaigns.csv      weekly campaign performance
//   AWS S3         crm/opportunities.jsonl      CRM opportunity export
//   AWS S3         billing/subscriptions.csv    subscription billing export
//   Azure Blob     erp/invoices.json            ERP invoice export
//   Azure Blob     servicedesk/tickets.json     support ticket export
//
// Deterministic (fixed seed, fixed as-of date): re-running gives identical files.
//   node scripts/generate-data.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";

const AS_OF = new Date(Date.UTC(2026, 11, 3)); // snapshot date: 3 Dec 2026
const HISTORY_START = new Date(Date.UTC(2024, 3, 1)); // 1 Apr 2024 (start of FY25)
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "data", "sources");
const DOMAIN = "kestrel.example";

// ---------------------------------------------------------------- rng
let seed = 20261203;
function rand() {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (a) => a[Math.floor(rand() * a.length)];
const chance = (p) => rand() < p;
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
function weighted(pairs) {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [v, w] of pairs) if ((r -= w) <= 0) return v;
  return pairs[pairs.length - 1][0];
}
function lognormal(median, spread = 0.6) {
  const u = Math.max(rand(), 1e-9), v = rand();
  return median * Math.exp(spread * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v));
}
const round = (x, to = 1) => Math.round(x / to) * to;

// ---------------------------------------------------------------- dates
const DAY = 86400000;
const addDays = (d, n) => new Date(d.getTime() + n * DAY);
const iso = (d) => d.toISOString().slice(0, 10);
const pad = (n) => String(n).padStart(2, "0");
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ddmmyyyy = (d, sep = "/") => `${pad(d.getUTCDate())}${sep}${pad(d.getUTCMonth() + 1)}${sep}${d.getUTCFullYear()}`;
const ddMonyyyy = (d) => `${pad(d.getUTCDate())}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
const yyyymmdd = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
const dim = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
const fyStart = (d) => (d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1);
const minDate = (a, b) => (a < b ? a : b);
function* months(from, to) {
  for (let y = from.getUTCFullYear(), m = from.getUTCMonth(); Date.UTC(y, m, 1) <= to.getTime(); m === 11 ? (m = 0, y++) : m++) yield [y, m];
}
// Business growth: ~22% YoY with a March (FY close) spike and a Diwali bump.
const SEASON = { 3: 0.95, 4: 0.9, 5: 0.92, 6: 0.95, 7: 0.97, 8: 1.0, 9: 1.12, 10: 1.08, 11: 1.05, 0: 0.98, 1: 1.05, 2: 1.45 };
const growth = (d) => Math.pow(1.22, (d - HISTORY_START) / (365 * DAY));

// ---------------------------------------------------------------- names (fictional)
const FIRST = ["Aarav", "Vivaan", "Aditya", "Arjun", "Kabir", "Rohan", "Ishaan", "Dev", "Karan", "Nikhil", "Rahul", "Siddharth", "Varun", "Yash", "Manav",
  "Ananya", "Diya", "Ishita", "Kavya", "Meera", "Neha", "Priya", "Riya", "Sanya", "Tanvi", "Aditi", "Pooja", "Simran", "Nisha", "Zoya",
  "Farhan", "Imran", "Sameer", "Arnav", "Pranav", "Harsh", "Gaurav", "Ritika", "Shreya", "Tara", "Aisha", "Naina", "Kriti", "Mihir", "Omkar"];
const LAST = ["Mehta", "Sharma", "Iyer", "Reddy", "Nair", "Kapoor", "Joshi", "Desai", "Kulkarni", "Batra", "Malhotra", "Sethi", "Rao", "Gupta", "Bose",
  "Chatterjee", "Pillai", "Menon", "Agarwal", "Bhatt", "Chawla", "Dutta", "Gill", "Khanna", "Mishra", "Patel", "Saxena", "Singh", "Verma", "Shetty"];
const usedNames = new Set();
function personName() {
  for (;;) { const n = `${pick(FIRST)} ${pick(LAST)}`; if (!usedNames.has(n)) { usedNames.add(n); return n; } }
}

const REGIONS = { North: ["Delhi", "Gurugram", "Noida", "Chandigarh", "Jaipur", "Lucknow"], West: ["Mumbai", "Pune", "Ahmedabad", "Surat", "Indore"],
  South: ["Bengaluru", "Hyderabad", "Chennai", "Kochi", "Coimbatore"], East: ["Kolkata", "Bhubaneswar", "Guwahati", "Patna"] };
const REGION_W = [["North", 30], ["West", 32], ["South", 28], ["East", 10]];

const CO_A = ["Arvind", "Sapphire", "Kaveri", "Orion", "Lotus", "Vertex", "Banyan", "Crest", "Indigo", "Saffron", "Granite", "Neem", "Zenith", "Coral",
  "Peacock", "Harbor", "Summit", "Amber", "Cedar", "Monarch", "Tulsi", "Falcon", "Quartz", "Riverstone", "Silverline", "Trident", "Unity", "Westbrook",
  "Yamuna", "Nilgiri", "Godavari", "Everest", "Sahyadri", "Deccan", "Malabar", "Konark", "Ajanta", "Narmada", "Shivalik", "Aravalli"];
const CO_B = ["Textiles", "Logistics", "Pharma", "Foods", "Engineering", "Auto Components", "Polymers", "Cold Chain", "Retail", "Chemicals",
  "Healthcare", "Constructions", "Electronics", "Packaging", "Agritech", "Steel", "Utilities", "Solar", "Warehousing", "Fleet Services"];
const CO_C = ["Pvt Ltd", "Private Limited", "Ltd", "LLP", "Industries"];
const customers = [];
{
  const seen = new Set();
  while (customers.length < 420) {
    const name = `${pick(CO_A)} ${pick(CO_B)} ${pick(CO_C)}`;
    if (seen.has(name)) continue;
    seen.add(name);
    const region = weighted(REGION_W);
    customers.push({ name, region, city: pick(REGIONS[region]),
      segment: weighted([["Enterprise", 18], ["Mid-Market", 37], ["SMB", 45]]),
      firstSeen: addDays(HISTORY_START, int(-900, 950)) });
  }
}
const SEG_SIZE = { Enterprise: 3.2, "Mid-Market": 1.4, SMB: 0.6 };

// ---------------------------------------------------------------- products
// name -> [category, list price INR, unit cost INR, weight]
const PRODUCTS = {
  "Sensor Kit S1":        ["Hardware", 18500, 11200, 22],
  "Gateway Pro":          ["Hardware", 64000, 41000, 14],
  "Edge Controller X":    ["Hardware", 142000, 96000, 6],
  "Fleet Monitor (annual)": ["Software", 240000, 38000, 12],
  "Analytics Suite (annual)": ["Software", 410000, 52000, 6],
  "Installation & Setup": ["Services", 45000, 27000, 14],
  "AMC - Support Contract": ["Services", 96000, 42000, 10],
  "Training Workshop":    ["Services", 30000, 14000, 6],
};
const PRODUCT_NAMES = Object.keys(PRODUCTS);

// ---------------------------------------------------------------- employees (HR roster, Google Sheets)
const DEPTS = {
  Sales: { share: 0.17, roles: ["Account Executive", "Senior Account Executive", "Sales Manager"], ctc: 1400000 },
  Marketing: { share: 0.07, roles: ["Marketing Executive", "Growth Manager", "Content Lead"], ctc: 1200000 },
  Engineering: { share: 0.3, roles: ["Software Engineer", "Senior Software Engineer", "Engineering Manager", "QA Engineer"], ctc: 2000000 },
  Product: { share: 0.06, roles: ["Product Manager", "Designer", "Product Analyst"], ctc: 2100000 },
  "Customer Support": { share: 0.15, roles: ["Support Engineer", "Senior Support Engineer", "Support Lead"], ctc: 750000 },
  Operations: { share: 0.14, roles: ["Field Technician", "Supply Chain Executive", "Operations Manager"], ctc: 650000 },
  Finance: { share: 0.06, roles: ["Accountant", "Financial Analyst", "Finance Manager"], ctc: 1100000 },
  HR: { share: 0.05, roles: ["HR Executive", "Talent Partner", "HR Manager"], ctc: 950000 },
};
const DEPT_NAMES = Object.keys(DEPTS);
const OFFICES = ["Bengaluru HQ", "Mumbai", "Gurugram", "Hyderabad", "Pune", "Remote"];
let empSeq = 1000;
const employees = [];
function hire(dept, joined, fixed = {}) {
  const d = DEPTS[dept];
  const e = { id: `KS${++empSeq}`, name: fixed.name ?? personName(), dept, role: fixed.role ?? pick(d.roles), office: fixed.office ?? weighted(OFFICES.map((o, i) => [o, i === 0 ? 4 : 1.4])),
    joined, exit: null, exitType: null, type: weighted([["Full-time", 88], ["Contract", 8], ["Intern", 4]]), gender: weighted([["Male", 61], ["Female", 38], ["Non-binary", 1]]),
    ctc: round(lognormal(d.ctc, 0.35), 1000), rating: chance(0.08) ? null : weighted([[5, 10], [4, 34], [3, 40], [2, 12], [1, 4]]), manager: null, fixed: !!fixed.name };
  employees.push(e);
  return e;
}

// Named people who appear across systems (sales reps, support agents) - the
// cross-system name-matching problem only exists if the same people recur.
const SALES_TEAMS = { North: [], West: [], South: [], East: [] };
const salesReps = [];
for (const [region, n] of [["North", 5], ["West", 5], ["South", 4], ["East", 2]]) {
  for (let i = 0; i < n; i++) {
    const e = hire("Sales", addDays(HISTORY_START, int(-1400, -60)), { name: personName(), role: i === 0 ? "Sales Manager" : pick(["Account Executive", "Senior Account Executive"]), office: { North: "Gurugram", West: "Mumbai", South: "Bengaluru HQ", East: "Remote" }[region] });
    e.region = region; e.weight = 0.6 + rand() * 0.9;
    SALES_TEAMS[region].push(e); salesReps.push(e);
  }
}
// One rep leaves mid-FY26 and one joins in FY27 - real rosters move.
salesReps[3].exit = new Date(Date.UTC(2025, 8, 30)); salesReps[3].exitType = "Voluntary";
{
  const late = hire("Sales", new Date(Date.UTC(2026, 4, 4)), { name: personName(), role: "Account Executive", office: "Mumbai" });
  late.region = "West"; late.weight = 0.9; SALES_TEAMS.West.push(late); salesReps.push(late);
}
const supportAgents = [];
for (let i = 0; i < 9; i++) supportAgents.push(hire("Customer Support", addDays(HISTORY_START, int(-1200, -30)), { name: personName(), role: i === 0 ? "Support Lead" : pick(["Support Engineer", "Senior Support Engineer"]) }));

// Everyone else: a starting population, then monthly hiring and attrition.
for (const dept of DEPT_NAMES) {
  const target = Math.round(250 * DEPTS[dept].share) - employees.filter((e) => e.dept === dept).length;
  for (let i = 0; i < target; i++) hire(dept, addDays(HISTORY_START, -int(30, 2600)));
}
for (const [y, m] of months(HISTORY_START, AS_OF)) {
  const monthStart = new Date(Date.UTC(y, m, 1));
  const lastDay = y === AS_OF.getUTCFullYear() && m === AS_OF.getUTCMonth() ? AS_OF.getUTCDate() - 1 : dim(y, m);
  // attrition: ~1.25% of active people per month, a little higher in April (post-appraisal)
  for (const e of employees) {
    if (e.fixed || e.exit || e.joined > monthStart) continue;
    if (chance(m === 3 || m === 4 ? 0.019 : 0.0115)) {
      e.exit = new Date(Date.UTC(y, m, int(1, lastDay)));
      e.exitType = weighted([["Voluntary", 78], ["Involuntary", 22]]);
    }
  }
  // hiring: replace leavers and grow ~18%/yr
  const hires = Math.round(4 + 2.2 * rand() + (m === 6 || m === 7 ? 3 : 0));
  for (let i = 0; i < hires; i++) {
    const dept = weighted(DEPT_NAMES.map((d) => [d, DEPTS[d].share]));
    hire(dept, new Date(Date.UTC(y, m, int(1, lastDay))));
  }
}
for (const e of employees) {
  const mgrs = employees.filter((x) => x.dept === e.dept && /Manager|Lead/.test(x.role) && x.id !== e.id);
  e.manager = mgrs.length ? pick(mgrs).name : "Leadership Team";
}

// ---------------------------------------------------------------- sales orders (Excel)
const orders = [];
{
  let seq = 240000;
  const custFirstOrder = new Map();
  for (const [y, m] of months(HISTORY_START, AS_OF)) {
    const lastDay = y === AS_OF.getUTCFullYear() && m === AS_OF.getUTCMonth() ? AS_OF.getUTCDate() - 1 : dim(y, m);
    const n = Math.round(175 * SEASON[m] * growth(new Date(Date.UTC(y, m, 15))) * (lastDay / dim(y, m)) * (0.92 + rand() * 0.16));
    for (let i = 0; i < n; i++) {
      const date = new Date(Date.UTC(y, m, int(1, lastDay)));
      const cust = pick(customers.filter((c) => c.firstSeen <= date)) ?? pick(customers);
      const reps = SALES_TEAMS[cust.region].filter((r) => r.joined <= date && (!r.exit || r.exit >= date));
      const rep = weighted((reps.length ? reps : salesReps.filter((r) => !r.exit)).map((r) => [r, r.weight]));
      const product = weighted(PRODUCT_NAMES.map((p) => [p, PRODUCTS[p][3]]));
      const [category, price, cost] = PRODUCTS[product];
      const qty = category === "Hardware" ? Math.max(1, Math.round(lognormal(6 * SEG_SIZE[cust.segment], 0.7))) : category === "Software" ? 1 : Math.max(1, Math.round(lognormal(1.5 * SEG_SIZE[cust.segment], 0.5)));
      const discount = weighted([[0, 40], [5, 25], [10, 20], [15, 10], [20, 5]]) + (cust.segment === "Enterprise" ? 5 : 0);
      const gross = qty * price;
      const net = round(gross * (1 - discount / 100), 1);
      const ageDays = (AS_OF - date) / DAY;
      const status = ageDays < 7 ? weighted([["Processing", 60], ["Shipped", 35], ["Cancelled", 5]])
        : ageDays < 20 ? weighted([["Shipped", 45], ["Delivered", 48], ["Cancelled", 4], ["Processing", 3]])
        : weighted([["Delivered", 93], ["Cancelled", 4.5], ["Returned", 2.5]]);
      const id = `SO-${++seq}`;
      if (!custFirstOrder.has(cust.name)) custFirstOrder.set(cust.name, date);
      orders.push({ id, date, cust, rep, product, category, qty, price, discount, net, cogs: round(qty * cost, 1), status,
        channel: weighted([["Direct", 62], ["Partner", 28], ["Online", 10]]) });
    }
  }
}

function writeSalesXlsx(file) {
  const header = ["Order Date", "Order ID", "Customer", "Segment", "Region", "City", "Product", "Category", "Sales Rep", "Channel",
    "Qty", "Unit Price (₹)", "Discount %", "Net Amount ", "COGS", "Order Status"];
  const rows = [header];
  orders.forEach((o, i) => {
    let net = o.net;
    if (chance(0.02)) net = `₹ ${o.net.toLocaleString("en-IN")}`;
    else if (chance(0.005)) net = "NA";
    const rep = chance(0.06) ? (chance(0.5) ? o.rep.name.toUpperCase() : `${o.rep.name} `) : o.rep.name;
    rows.push([chance(0.035) ? ddmmyyyy(o.date, "-") : o.date, o.id, o.cust.name, o.cust.segment, o.cust.region, o.cust.city, o.product, o.category,
      rep, o.channel, o.qty, o.price, o.discount, net, o.cogs, o.status]);
    if (i === 700 || i === 2600) rows.push([]);
  });
  const ws = XLSX.utils.aoa_to_sheet(rows, { cellDates: true, dateNF: "dd-mmm-yyyy" });
  ws["!cols"] = header.map((h) => ({ wch: Math.max(11, h.length + 2) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Orders");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Sales register - maintained by Sales Ops"], ["Dummy data for EIOS Cloud. All names are fictional."]]), "README");
  save(file, XLSX.write(wb, { type: "buffer", bookType: "xlsx", compression: true }));
}

// ---------------------------------------------------------------- opex budget vs actual (Excel, wide)
const OPEX_CATS = { Salaries: 0.62, "Software & Tools": 0.07, "Travel": 0.05, "Marketing Programs": 0.0, "Facilities": 0.08, "Training": 0.02, "Contractors": 0.06 };
const opex = []; // {dept, cat, ym, budget, actual}
for (const dept of DEPT_NAMES) {
  for (const cat of Object.keys(OPEX_CATS)) {
    if (cat === "Marketing Programs" && dept !== "Marketing") continue;
    for (const [y, m] of months(HISTORY_START, new Date(Date.UTC(2027, 2, 1)))) {
      const mid = new Date(Date.UTC(y, m, 15));
      const deptHead = employees.filter((e) => e.dept === dept && e.joined <= mid && (!e.exit || e.exit > mid)).length || 3;
      const base = cat === "Marketing Programs" ? 2800000 * growth(mid) * (m === 2 || m === 9 ? 1.4 : 1)
        : cat === "Salaries" ? deptHead * DEPTS[dept].ctc / 12
        : deptHead * DEPTS[dept].ctc / 12 * (OPEX_CATS[cat] / 0.62);
      const budget = round(base * (cat === "Salaries" ? 1.02 : 1.0), 1000);
      const closed = Date.UTC(y, m + 1, 1) <= Date.UTC(AS_OF.getUTCFullYear(), AS_OF.getUTCMonth(), 1);
      const actual = closed ? round(budget * (cat === "Travel" ? 0.85 + rand() * 0.4 : cat === "Software & Tools" ? 0.95 + rand() * 0.2 : 0.93 + rand() * 0.12), 1000) : null;
      opex.push({ dept, cat, ym: `${y}-${pad(m + 1)}`, label: `${MON[m]}-${String(y).slice(2)}`, budget, actual });
    }
  }
}
function writeOpexXlsx(file) {
  // Finance's favourite shape: one row per department x category x (Budget|Actual),
  // one COLUMN per month. Great to read, terrible to query - the transform unpivots it.
  const monthsList = [...new Set(opex.map((o) => o.ym))].sort();
  const labels = monthsList.map((ym) => opex.find((o) => o.ym === ym).label);
  const rows = [["Kestrel Systems - Opex tracker (INR)"], [], ["Department", "Cost Category", "Type", ...labels]];
  const groups = new Map();
  for (const o of opex) {
    const k = `${o.dept}|${o.cat}`;
    if (!groups.has(k)) groups.set(k, {});
    groups.get(k)[o.ym] = o;
  }
  for (const [k, byMonth] of groups) {
    const [dept, cat] = k.split("|");
    rows.push([dept, cat, "Budget", ...monthsList.map((ym) => byMonth[ym]?.budget ?? "")]);
    rows.push([dept, cat, "Actual", ...monthsList.map((ym) => byMonth[ym]?.actual ?? "")]);
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Opex FY25-FY27");
  save(file, XLSX.write(wb, { type: "buffer", bookType: "xlsx", compression: true }));
}

// ---------------------------------------------------------------- marketing campaigns (Google Sheets)
// channel -> [spend scale, cost per click INR, click-through rate, click->MQL rate]
const CHANNELS = { "Google Ads": [1.0, 72, 0.021, 0.026], LinkedIn: [1.5, 185, 0.0065, 0.032], Meta: [0.6, 24, 0.011, 0.011], Email: [0.12, 6, 0.028, 0.02], Webinar: [0.45, 45, 0.04, 0.11], "Trade Events": [2.6, 320, 0.05, 0.16] };
const CAMPAIGNS = [["Q1 Fleet Visibility", "Google Ads"], ["Cold Chain Compliance", "LinkedIn"], ["Gateway Pro Launch", "Meta"], ["Analytics Suite Webinar Series", "Webinar"],
  ["Customer Newsletter", "Email"], ["IndiaIoT Expo", "Trade Events"], ["Brand Search", "Google Ads"], ["CXO Retargeting", "LinkedIn"], ["SMB Starter Offer", "Meta"], ["Partner Roadshow", "Trade Events"]];
const campaignRows = [];
for (let wk = new Date(Date.UTC(2024, 3, 1)); wk < AS_OF; wk = addDays(wk, 7)) {
  for (const [name, channel] of CAMPAIGNS) {
    if (channel === "Trade Events" && chance(0.8)) continue;
    if (chance(0.08)) continue;
    const [scale, cpc, ctr, convToLead] = CHANNELS[channel];
    const spend = round(lognormal(85000 * scale * growth(wk), 0.35), 100);
    const clicks = Math.round((spend / cpc) * (0.85 + rand() * 0.3));
    const impressions = Math.round((clicks / ctr) * (0.9 + rand() * 0.2));
    const leads = Math.round(clicks * convToLead * (0.7 + rand() * 0.6));
    const sqls = Math.round(leads * (0.22 + rand() * 0.15));
    campaignRows.push({ week: wk, name, channel, spend, impressions, clicks, leads, sqls });
  }
}
function writeCampaignsCsv(file) {
  const lines = [["Week Starting", "Campaign", "Channel", "Spend (INR)", "Impressions", "Clicks", "Leads (MQL)", "SQLs"].join(",")];
  for (const r of campaignRows) {
    const spend = chance(0.25) ? `"₹${r.spend.toLocaleString("en-IN")}"` : String(r.spend);
    lines.push([ddmmyyyy(r.week), csv(r.name), r.channel, spend, r.impressions, chance(0.01) ? "" : r.clicks, r.leads, chance(0.02) ? "NA" : r.sqls].join(","));
  }
  save(file, lines.join("\n") + "\n");
}

// ---------------------------------------------------------------- CRM opportunities (AWS S3)
const STAGES_OPEN = ["Prospecting", "Qualification", "Proposal", "Negotiation"];
const PROB = { Prospecting: 10, Qualification: 25, Proposal: 50, Negotiation: 75, "Closed Won": 100, "Closed Lost": 0 };
const opps = [];
{
  let seq = 880000;
  for (let d = new Date(HISTORY_START); d < AS_OF; d = addDays(d, 1)) {
    const n = Math.round((1.8 + rand() * 2.4) * growth(d) * (d.getUTCDay() === 0 || d.getUTCDay() === 6 ? 0.25 : 1));
    for (let i = 0; i < n; i++) {
      const cust = pick(customers);
      const reps = SALES_TEAMS[cust.region].filter((r) => r.joined <= d && (!r.exit || r.exit >= d));
      const rep = pick(reps.length ? reps : salesReps.filter((r) => !r.exit));
      const product = weighted(PRODUCT_NAMES.map((p) => [p, PRODUCTS[p][3]]));
      const amount = round(lognormal(PRODUCTS[product][1] * 4 * SEG_SIZE[cust.segment], 0.7), 1000);
      const age = (AS_OF - d) / DAY;
      const cycle = Math.round(lognormal(cust.segment === "Enterprise" ? 75 : cust.segment === "Mid-Market" ? 48 : 28, 0.45));
      let stage;
      if (age > cycle) stage = weighted([["Closed Won", 31], ["Closed Lost", 57], ["Negotiation", 4], ["Proposal", 5], ["Qualification", 3]]);
      else stage = weighted(STAGES_OPEN.map((s, k) => [s, [35, 30, 22, 13][k]]));
      const closed = stage.startsWith("Closed") ? addDays(d, Math.min(cycle, Math.floor(age))) : null;
      opps.push({
        opportunityId: `OPP-${++seq}`, createdAt: new Date(d.getTime() + int(4 * 3600, 13 * 3600) * 1000).toISOString(),
        accountName: cust.name, ownerName: rep.name, segment: cust.segment, region: cust.region, productInterest: product,
        leadSource: weighted([["Google Ads", 16], ["LinkedIn", 12], ["Meta", 6], ["Webinar", 10], ["Trade Events", 8], ["Email", 6], ["Referral", 18], ["Partner", 14], ["Outbound", 10]]),
        stage, probability: chance(0.04) ? null : PROB[stage], amount: chance(0.02) ? null : amount,
        expectedCloseDate: iso(addDays(d, cycle)), closedAt: closed ? closed.toISOString() : null,
        lossReason: stage === "Closed Lost" ? pick(["Price", "Chose competitor", "No budget", "No decision", "Feature gap", "Timing"]) : null,
      });
    }
  }
}

// ---------------------------------------------------------------- subscriptions (AWS S3, billing export)
const PLANS = { Starter: 18000, Growth: 52000, Enterprise: 165000 }; // MRR in INR
const subs = [];
{
  let seq = 5000;
  // existing base on day one, then new subscriptions from software orders
  for (let i = 0; i < 120; i++) {
    const cust = pick(customers);
    subs.push(makeSub(`SUB-${++seq}`, cust, addDays(HISTORY_START, -int(30, 700))));
  }
  for (const o of orders.filter((x) => x.category === "Software" && x.status !== "Cancelled")) {
    if (chance(0.55)) subs.push(makeSub(`SUB-${++seq}`, o.cust, addDays(o.date, int(0, 10))));
  }
  function makeSub(id, cust, start) {
    const plan = cust.segment === "Enterprise" ? weighted([["Enterprise", 70], ["Growth", 30]]) : cust.segment === "Mid-Market" ? weighted([["Growth", 65], ["Starter", 25], ["Enterprise", 10]]) : weighted([["Starter", 80], ["Growth", 20]]);
    const mrr = round(PLANS[plan] * (0.85 + rand() * 0.35), 100);
    // monthly churn hazard by plan
    const hazard = { Starter: 0.028, Growth: 0.014, Enterprise: 0.006 }[plan];
    let cancel = null;
    for (let d = addDays(start, 30); d < AS_OF; d = addDays(d, 30)) if (chance(hazard)) { cancel = d; break; }
    return { id, cust, plan, mrr, start, cancel, cycle: plan === "Starter" ? "Monthly" : weighted([["Annual", 60], ["Quarterly", 25], ["Monthly", 15]]) };
  }
}

// ---------------------------------------------------------------- invoices (Azure Blob, ERP)
const invoices = [];
{
  let seq = 70000;
  for (const o of orders) {
    if (o.status === "Cancelled" || o.status === "Processing") continue;
    const invDate = addDays(o.date, int(0, 4));
    if (invDate >= AS_OF) continue;
    const terms = o.cust.segment === "Enterprise" ? 45 : 30;
    const due = addDays(invDate, terms);
    // payment behaviour: most pay near terms, some late, some still unpaid
    const lateness = weighted([[-12, 24], [-3, 34], [9, 20], [25, 12], [50, 6], [95, 4]]) + int(-4, 4);
    let paid = addDays(due, lateness);
    if (paid >= AS_OF || chance(0.01)) paid = null;
    const amount = o.status === "Returned" ? -o.net : o.net;
    invoices.push({ INVOICE_NO: `INV/${fyStart(invDate) + 1 - 2000}/${++seq}`, INVOICE_DATE: yyyymmdd(invDate), CUSTOMER_NAME: o.cust.name.toUpperCase(),
      SALES_ORDER: o.id, AMOUNT_EXCL_TAX: amount, GST: round(amount * 0.18, 1), DUE_DATE: yyyymmdd(due), PAYMENT_DATE: paid ? yyyymmdd(paid) : null,
      CURRENCY: "INR", BU: o.category.toUpperCase() });
  }
}

// ---------------------------------------------------------------- support tickets (Azure Blob, service desk)
const tickets = [];
{
  let seq = 310000;
  const SLA_HRS = { P1: 4, P2: 12, P3: 48, P4: 120 };
  const supportCusts = customers.slice(0, 260);
  for (let d = new Date(HISTORY_START); d < AS_OF; d = addDays(d, 1)) {
    const n = Math.round((5 + rand() * 6) * growth(d) * (d.getUTCDay() === 0 ? 0.35 : 1));
    for (let i = 0; i < n; i++) {
      const created = new Date(d.getTime() + int(3 * 3600, 15 * 3600) * 1000);
      const priority = weighted([["P1", 5], ["P2", 18], ["P3", 52], ["P4", 25]]);
      const agent = pick(supportAgents);
      const resHrs = lognormal(SLA_HRS[priority] * 0.55, 0.8);
      let resolved = new Date(created.getTime() + resHrs * 3600 * 1000);
      if (resolved > AS_OF) resolved = null;
      const status = resolved ? weighted([["Resolved", 30], ["Closed", 70]]) : weighted([["Open", 45], ["In Progress", 40], ["Pending Customer", 15]]);
      const frMins = Math.round(lognormal({ P1: 12, P2: 35, P3: 120, P4: 300 }[priority], 0.7));
      tickets.push({
        TICKET_ID: `TCK-${++seq}`, CREATED_AT: created.toISOString(), RESOLVED_AT: resolved ? resolved.toISOString() : null,
        CUSTOMER: pick(supportCusts).name, PRIORITY: priority,
        CATEGORY: weighted([["Device Connectivity", 26], ["Dashboard / Reports", 18], ["Billing", 10], ["Installation", 12], ["Hardware Fault", 14], ["Access & Login", 12], ["Feature Request", 8]]),
        CHANNEL: weighted([["Email", 38], ["Phone", 24], ["Portal", 28], ["WhatsApp", 10]]),
        ASSIGNEE: `${agent.name.toLowerCase().replace(/ /g, ".")}@${DOMAIN}`, STATUS: status,
        FIRST_RESPONSE_MINS: frMins,
        CSAT: resolved && chance(0.42) ? (resHrs > SLA_HRS[priority] ? weighted([[1, 18], [2, 22], [3, 30], [4, 20], [5, 10]]) : weighted([[2, 4], [3, 14], [4, 40], [5, 42]])) : null,
        SLA_BREACHED: resolved ? (resHrs > SLA_HRS[priority] ? "Y" : "N") : ((AS_OF - created) / 3600000 > SLA_HRS[priority] ? "Y" : "N"),
      });
    }
  }
}

// ---------------------------------------------------------------- writers
function csv(v) { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
function save(file, data) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); }

function writeHrCsv(file) {
  const lines = [["Emp ID", "Full Name", "Department", "Designation", "Location", "Date of Joining", "Exit Date", "Exit Type", "Employment Type", "Gender", "Reporting Manager", "Annual CTC", "Last Rating"].join(",")];
  for (const e of employees) {
    const ctc = chance(0.4) ? `"${e.ctc.toLocaleString("en-IN")}"` : String(e.ctc);
    lines.push([e.id, csv(e.name), csv(e.dept), csv(e.role), csv(e.office), ddMonyyyy(e.joined), e.exit ? ddMonyyyy(e.exit) : "", e.exitType ?? "", e.type, e.gender, csv(e.manager), ctc, e.rating ?? "NA"].join(","));
  }
  save(file, lines.join("\n") + "\n");
}
function writeOppsJsonl(file) { save(file, opps.map((o) => JSON.stringify(o)).join("\n") + "\n"); }
function writeSubsCsv(file) {
  const lines = ["subscription_id,customer_name,plan,mrr_inr,billing_cycle,start_date,cancelled_at,status"];
  for (const s of subs) lines.push([s.id, csv(s.cust.name), s.plan, s.mrr, s.cycle, iso(s.start), s.cancel ? `${iso(s.cancel)} 00:00:00+00` : "", s.cancel ? "cancelled" : "active"].join(","));
  save(file, lines.join("\n") + "\n");
}
function writeAzure(file, name, rows) {
  save(file, JSON.stringify({ "@odata.context": `https://kestreldemo.blob.core.windows.net/$metadata#${name}`, exportedAt: AS_OF.toISOString(), value: rows }));
}

writeSalesXlsx(path.join(OUT, "excel", "sales_register.xlsx"));
writeOpexXlsx(path.join(OUT, "excel", "finance_opex.xlsx"));
writeHrCsv(path.join(OUT, "google-sheets", "hr_roster.csv"));
writeCampaignsCsv(path.join(OUT, "google-sheets", "marketing_campaigns.csv"));
writeOppsJsonl(path.join(OUT, "aws-s3", "crm", "opportunities", "part-00000.jsonl"));
writeSubsCsv(path.join(OUT, "aws-s3", "billing", "subscriptions.csv"));
writeAzure(path.join(OUT, "azure-blob", "erp", "invoices.json"), "invoices", invoices);
writeAzure(path.join(OUT, "azure-blob", "servicedesk", "tickets.json"), "tickets", tickets);

const counts = { sales: orders.length, opex: opex.length, employees: employees.length, campaigns: campaignRows.length, opportunities: opps.length, subscriptions: subs.length, invoices: invoices.length, tickets: tickets.length };
save(path.join(OUT, "manifest.json"), JSON.stringify({
  as_of: iso(AS_OF), company: "Kestrel Systems (fictional)", note: "Dummy data. Every company, person and number is fictional.",
  people: [...salesReps.map((r) => ({ name: r.name, role: "Sales", team: r.region })), ...supportAgents.map((a) => ({ name: a.name, role: "Support", team: "Customer Support" }))],
  email_domain: DOMAIN, counts,
}, null, 2));
console.log("Generated:", counts);
