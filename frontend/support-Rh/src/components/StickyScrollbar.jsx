import { useEffect, useRef, useState } from 'react'

/* Barre de défilement horizontale collée en bas de l'écran pour un tableau large.
   Elle n'apparaît que lorsque la barre native du tableau est hors de l'écran
   (consultation des lignes du bas) et reste synchronisée avec elle.
   targetRef : le conteneur qui défile (overflow-x). Aucun de ses ancêtres ne
   doit être en overflow hidden/auto, sinon « sticky » ne colle plus à l'écran. */
export function StickyScrollbar({ targetRef }) {
  const barRef = useRef(null)
  const [size, setSize] = useState({ scroll: 0, client: 0 })
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const target = targetRef.current
    if (!target) return undefined
    const measure = () => {
      setSize({ scroll: target.scrollWidth, client: target.clientWidth })
      const box = target.getBoundingClientRect()
      // Le tableau occupe le bas de l'écran mais sa propre barre est plus bas : on montre la nôtre.
      setVisible(box.top < window.innerHeight && box.bottom > window.innerHeight)
    }
    const follow = () => {
      if (barRef.current && barRef.current.scrollLeft !== target.scrollLeft) barRef.current.scrollLeft = target.scrollLeft
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(target)
    if (target.firstElementChild) observer?.observe(target.firstElementChild)
    target.addEventListener('scroll', follow, { passive: true })
    window.addEventListener('scroll', measure, { passive: true })
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      target.removeEventListener('scroll', follow)
      window.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
    }
  }, [targetRef])

  useEffect(() => {
    if (visible && barRef.current && targetRef.current) barRef.current.scrollLeft = targetRef.current.scrollLeft
  }, [visible, targetRef])

  if (size.scroll <= size.client + 1) return null
  return (
    <div
      ref={barRef}
      aria-hidden="true"
      data-testid="sticky-scrollbar"
      className={`sticky bottom-0 z-40 overflow-x-auto overflow-y-hidden border-t border-line bg-white/95 backdrop-blur [scrollbar-color:#94a3b8_#f1f5f9] [scrollbar-width:auto] ${visible ? '' : 'hidden'}`}
      onScroll={(event) => { if (targetRef.current) targetRef.current.scrollLeft = event.currentTarget.scrollLeft }}
    >
      <div className="h-3" style={{ width: size.scroll }} />
    </div>
  )
}
