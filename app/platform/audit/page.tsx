import Link from 'next/link'
import AuditTrail from '@/app/components/audit/AuditTrail'

// The platform's audit trail: every TMC, every company and the platform's own
// events. The /platform layout already admits platform admins only.
export default function PlatformAuditPage() {
  return (
    <div>
      <Link href="/platform" style={{ fontSize: 13, color: '#3730A3', textDecoration: 'none' }}>← Platform</Link>
      <div style={{ height: 12 }} />
      <AuditTrail
        mode="platform"
        title="Audit trail"
        intro="Activity across the whole platform: every TMC, every company and the platform's own events, newest first. Nothing here can be edited."
      />
    </div>
  )
}
