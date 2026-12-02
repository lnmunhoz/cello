import { useState, type RefCallback } from "react"

/**
 * An element's width in px, kept current as it resizes: pass the returned ref callback to the element.
 * 0 until the element is there. The browser tells when the size changes, so nothing polls.
 */
export function useElementWidth(): readonly [RefCallback<HTMLElement>, number] {
  const [width, setWidth] = useState(0)
  // A ref callback rather than an effect: it measures as the element arrives, and React runs the returned cleanup as it goes.
  const measure = (element: HTMLElement | null) => {
    if (!element) return
    setWidth(element.getBoundingClientRect().width)
    const observer = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width))
    observer.observe(element)
    return () => observer.disconnect()
  }
  return [measure, width]
}
