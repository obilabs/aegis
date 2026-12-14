'use client'

import { QuickActions } from './QuickActions'
import { PolicyProgressWidget } from './PolicyProgressWidget'
import { TrainingProgressWidget } from './TrainingProgressWidget'
import { MySoftwareWidget } from './MySoftwareWidget'
import { MyHardwareWidget } from './MyHardwareWidget'
import { MyTicketsWidget } from './MyTicketsWidget'
import { useFeature } from '@/lib/hooks/useFeatures'

interface MyHubProps {
  userName: string
  jobTitleName?: string
  department?: string
}

export function MyHub({ userName, jobTitleName, department }: MyHubProps) {
  // AI is off by default; only offer "Ask AI" when the assistant is enabled.
  const { isEnabled: aiChatEnabled } = useFeature('ai_chat')
  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-slate-100">
          Welcome, {userName.split(' ')[0]}
        </h1>
        {(jobTitleName || department) && (
          <p className="text-slate-400 mt-1">
            {[jobTitleName, department].filter(Boolean).join(' · ')}
          </p>
        )}
      </div>

      {/* Quick Actions */}
      <QuickActions aiEnabled={aiChatEnabled} />

      {/* Widgets Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Left column: Tickets + Compliance */}
        <div className="space-y-5">
          <MyTicketsWidget />
          <PolicyProgressWidget />
        </div>

        {/* Right column: Training + Assets */}
        <div className="space-y-5">
          <TrainingProgressWidget />
          <MySoftwareWidget />
          <MyHardwareWidget />
        </div>
      </div>
    </div>
  )
}
