'use client'

/**
 * Keeps an element (a page sidebar) in view while the window scrolls, without
 * leaving its column.
 *
 * CSS `position: sticky` cannot do this in the portal: <main> has
 * `overflow: auto`, which makes it the sticky container, and <main> itself does
 * not scroll (the window does), so a sticky child never sticks. Changing
 * <main>'s overflow would affect every page; this moves only the element that
 * asks for it, and never past the bottom of its parent.
 */
import { useEffect, type RefObject } from 'react'

/** `ready` re-attaches once the element exists (e.g. after data loads). */
export function useFollowScroll(ref: RefObject<HTMLElement | null>, ready: unknown, topGap = 80) {
  useEffect(() => {
    const el = ref.current
    const parent = el?.parentElement
    if (!el || !parent) return
    let frame = 0
    const place = () => {
      frame = 0
      el.style.transform = ''
      const parentBox = parent.getBoundingClientRect()
      const elBox = el.getBoundingClientRect()
      const room = parentBox.height - elBox.height - (elBox.top - parentBox.top)
      const shift = Math.min(Math.max(0, topGap - elBox.top), Math.max(0, room))
      if (shift > 0) el.style.transform = `translateY(${shift}px)`
    }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(place) }
    place()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (frame) cancelAnimationFrame(frame)
      el.style.transform = ''
    }
  }, [ref, ready, topGap])
}
