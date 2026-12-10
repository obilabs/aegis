import Link from 'next/link'
import { splitAnswer } from '@/lib/chat-links'

/** An AI chat answer as plain text, with known Aegis paths made clickable. */
export function ChatAnswer({ text, cited = [], className }: { text: string; cited?: string[]; className?: string }) {
  return (
    <div className={className}>
      {splitAnswer(text, cited).map((part, i) =>
        part.kind === 'link' ? (
          <Link key={i} href={part.href} className="text-brand-400 underline hover:text-brand-300">
            {part.text}
          </Link>
        ) : (
          <span key={i}>{part.text}</span>
        ),
      )}
    </div>
  )
}
