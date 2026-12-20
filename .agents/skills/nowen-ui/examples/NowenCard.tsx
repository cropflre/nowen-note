import React, { useEffect, useRef } from 'react'

type NowenCardProps = React.HTMLAttributes<HTMLDivElement> & {
  /** 可选自定义 Spotlight 光色，默认跟随当前主题 --color-primary */
  spotlightColor?: string
  /** 轻量模式：关闭跟手 Spotlight 与装饰动效，保留语义材质与清晰交互 */
  lightweight?: boolean
  /** 是否开启可点击态微抬与按压反馈 */
  interactive?: boolean
}

export function NowenCard({
  children,
  className = '',
  spotlightColor = 'color-mix(in srgb, var(--color-primary) 18%, transparent)',
  lightweight = false,
  interactive = true,
  ...props
}: NowenCardProps) {
  const ref = useRef<HTMLDivElement>(null)
  const rafRef = useRef(0)

  useEffect(() => () => cancelAnimationFrame(rafRef.current), [])

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (lightweight || !interactive) return
    cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(() => {
      const element = ref.current
      if (!element) return
      const rect = element.getBoundingClientRect()
      element.style.setProperty('--spotlight-x', `${event.clientX - rect.left}px`)
      element.style.setProperty('--spotlight-y', `${event.clientY - rect.top}px`)
    })
  }

  return (
    <div
      ref={ref}
      onPointerMove={handlePointerMove}
      className={`nowen-glass group ${interactive ? 'nowen-card cursor-pointer' : 'relative overflow-hidden rounded-2xl p-5'} ${className}`}
      style={{ '--spotlight-color': spotlightColor } as React.CSSProperties}
      {...props}
    >
      {!lightweight && interactive && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -inset-px hidden rounded-2xl opacity-0 transition-opacity duration-300 dark:block group-hover:opacity-100"
          style={{
            background:
              'radial-gradient(600px circle at var(--spotlight-x, 50%) var(--spotlight-y, 50%), var(--spotlight-color), transparent 42%)',
          }}
        />
      )}
      <div className="relative z-10">{children}</div>
    </div>
  )
}
