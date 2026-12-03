# CBT: Corporate Booking Tool (TravelDesk by Amadeus)

Corporate travel booking for travel management companies: client companies'
policies, approvals, negotiated deals and pricing; flight search, booking,
ticketing, cancellation and refunds through the Amadeus flight API; expense
claims with an in-browser receipt reader. Next.js 16, TypeScript, PostgreSQL.

**Start with the handbook: [docs/handoff/README.md](docs/handoff/README.md).**
It covers setup, architecture, every folder, each feature's logic, testing,
debugging, deployment, the design decisions and the roadmap.

Quick start (PowerShell, PostgreSQL running, `.env.local` configured as in
[docs/handoff/02-setup-and-running.md](docs/handoff/02-setup-and-running.md)):

```powershell
npm.cmd ci
npm.cmd run db:create
npm.cmd run db:app-login
npm.cmd run dev
```

The handbook replaces the September 2026 `CBT-Architecture.docx` (Supabase
era), which is in git history.
