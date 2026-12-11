import AuditTrail from '@/app/components/audit/AuditTrail'

// The TMC's audit trail: its own entries and its clients'. Opened by holders
// of view_audit (TMC admins for now); the page gate in proxy.ts and the API
// both check it.
export default function TmcAuditPage() {
  return (
    <main className="page-frame">
      <AuditTrail
        mode="tmc"
        title="Audit trail"
        intro="Who did what across your TMC and your clients: sign-ins, bookings, approvals, refunds, exports and every change to settings, newest first. Nothing here can be edited."
      />
    </main>
  )
}
