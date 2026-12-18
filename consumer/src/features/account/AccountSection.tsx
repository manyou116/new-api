import type { ReactNode } from 'react'
import { ChevronRight, type LucideIcon } from 'lucide-react'

export function AccountSection({
  icon: Icon,
  title,
  status,
  children,
}: {
  icon: LucideIcon
  title: string
  status?: ReactNode
  children: ReactNode
}) {
  return (
    <details className="account-section">
      <summary>
        <Icon size={18} aria-hidden />
        <span>{title}</span>
        {status}
        <ChevronRight className="account-chevron" size={17} aria-hidden />
      </summary>
      <div className="stack account-section-body">{children}</div>
    </details>
  )
}
