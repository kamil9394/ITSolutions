# Asset Manager — AS & CL

IT asset and stock management for two independent company inventories (**AS** and **CL**), managed from the combined **DSV** view. Built with **React (Vite)** and **Supabase** (Postgres, Auth, Realtime).

## Features

| Area | What it does |
|---|---|
| **Assets** | Laptops, docking stations, monitors, headsets, bags, mice, keyboards (categories are editable). Unique asset ID per item, auto-generated like `AS-LAP-00001` if left blank. Serial numbers are **required** only for categories flagged "serial required" (laptop, dock, monitor by default) and **optional** for accessories. Serials are unique per category. |
| **Bulk edit & delete** | Tick assets on the Assets page (or select all matching the filters) to change company, category, location, brand, model, supplier, dates, cost or notes in one go, or to delete them. When the category or company changes, auto-generated asset IDs are renumbered (e.g. `AS-LAP-00001` → `AS-MON-00004`); custom IDs are kept. |
| **Users & employees** | Settings → Users: add users with a password, edit names, change roles, set passwords, delete users. Employees can be added, edited and deleted (after returning their assets). |
| **Two company stocks** | Every asset belongs to AS or CL. The DSV scope shows combined stock; AS and CL scopes show each company separately. Transfers between companies are tracked. |
| **Assignment** | Admin enters an employee **email** (name/department optional). The employee record is created automatically. The asset leaves available stock immediately. The *Assign assets* page lets you hand out a whole kit (laptop + dock + mouse…) in one go. |
| **Stock states** | available · assigned · in repair · damaged · lost · retired. Returns record condition (good → available, damaged, needs repair). |
| **Integrity** | Status, company, location and assignee can **only** change through database functions (assign / return / transfer / set status / audit), enforced by a trigger, so stock counts can't drift. Each change is written to an append-only history. |
| **Bulk upload** | Two separate uploads from Excel (.xlsx/.xls) or CSV: **Add stock** (company, category, brand, model, serial number — blank cells allowed) and **Assign stock** (employee email plus asset ID, serial, or company + category). Preview with row-level checks, per-row results and an error download. |
| **Audits** | Start an audit scoped by company / location / category (optionally including assigned assets). Scan or type asset ID **or** serial; mark found, damaged, missing; wrong-location and unexpected assets are detected. On completion, unchecked items become missing and you can **reconcile** (missing → lost, damaged → damaged, location updated). |
| **Dashboard** | KPIs, per-company stock cards, stock-by-category chart, status breakdown, 30-day movement trend, low-stock alerts (per-category minimum), recent activity, audit progress. Live via Supabase Realtime. |
| **History** | Full trail of receipts, assignments, returns, transfers, status changes, edits and audit results, with who and when. |
| **Reports** | Available Stock · Assigned Assets · Stock Summary · Asset Movement · Audit Report · Damaged & Lost · Employee Assets · Company Stock. Filters: company, category, status, employee, date range, location (per report). Export to **Excel, CSV, PDF**. Reports refresh automatically when stock changes. |
| **Roles** | `admin` (full access) and `viewer` (read-only). The **first user to sign up becomes admin**; promote others in *Settings → Users*. Enforced with Row Level Security. |

## Setup

### 1. Create the database
1. Create a project at [supabase.com](https://supabase.com).
2. Open **SQL Editor**, paste the contents of `supabase/migrations/20261123000000_asset_management.sql`, and run it.
   (Or with the Supabase CLI: `supabase link` then `supabase db push`.)
3. Realtime is enabled for the asset tables by the migration. If you created the project with Realtime turned off, enable it under **Database → Replication** for `assets`, `asset_movements`, `audits`, `audit_items`.

### 2. Run the app
```bash
cp .env.example .env        # then fill in Project URL and anon key (Project Settings → API)
npm install
npm run dev                 # http://localhost:5173
```

### 3. First login
Click **Create account** on the sign-in screen. The first account becomes **admin**. If email confirmation is on (Auth → Providers → Email), confirm the email first. Later sign-ups are viewers until promoted.

To make someone admin from SQL:
```sql
update public.profiles set role = 'admin' where email = 'someone@dsv.com';
```

### 4. Deploy
`npm run build` produces `dist/`. Host anywhere static (Vercel, Netlify, Cloudflare Pages, S3). It's a single-page app, so unknown paths must serve `index.html`. Config for Netlify (`public/_redirects`) and Vercel (`vercel.json`) is included.

## Bulk upload

Stock and assignment are uploaded separately, from the two tabs on **Bulk upload**. Each tab has its own template.

**Add stock** — any cell may be blank. A row that matches an existing asset (same `asset_tag`, or same serial number) updates that asset with the cells you filled in; choose *Skip them* to leave existing items untouched. Other rows go into stock as available. Every cell in the preview can be edited before uploading.

| Column | Notes |
|---|---|
| `company` | `AS`, `CL` or `SHARED`. Blank uses the default company chosen on the page (new items only) |
| `category` | Name or code (Laptop/LAP, Monitor/MON…). Blank becomes "Other"; a new name creates that category |
| `brand`, `model` | Optional |
| `serial_number` | Optional, for every category. Must not repeat within a category |

**Assign stock** — assigns items that are already in stock.

| Column | Notes |
|---|---|
| `employee_email` | Required. The employee is created if new |
| `employee_name`, `department` | Optional |
| `asset_tag` **or** `serial_number` **or** `company` + `category` | Picks the item. With company + category, the oldest available item of that category is assigned |

Run `supabase/migrations/20261129000000_stock_and_assign_uploads.sql` and then `20261201000000_shared_crud_bulk_edit.sql` in the SQL editor.

## How stock is counted
- **Available / assigned / in repair / damaged / lost / retired** = current status of each asset.
- **Received** = assets added (manually or by import) in the period.
- **Transfer in / out** = moves between AS and CL in the period.
- **Returned** = returns from employees in the period.
- **Total held** = all non-retired assets currently owned by that company.

## Project layout
```
supabase/migrations/   schema, triggers, RPC functions, views, RLS
src/lib/               supabase client, queries, report definitions, Excel/CSV/PDF export
src/context/           auth, lookups, company scope, toasts
src/components/        layout, tables, modals for assign/return/transfer/status/edit
src/pages/             Dashboard, Assets, AssetDetail, AssignAsset, Import, Employees,
                       EmployeeDetail, Audits, AuditDetail, Reports, History, Settings
```

## Database functions (callable via `supabase.rpc`)
`assign_asset`, `return_asset`, `transfer_asset`, `set_asset_status`, `bulk_import_stock`, `bulk_assign_stock`, `start_audit`, `record_audit_check`, `complete_audit`. All check that the caller is an admin and lock the asset row, so two people can't assign the same laptop at once.

## Note on the Excel library
`package.json` installs SheetJS from its official CDN (`https://cdn.sheetjs.com/...`), which is the maintained build. If your network blocks that host, run `npm install xlsx@0.18.5` instead. The code works with either.
