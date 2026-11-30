export function PiMark({ size = 18 }: { size?: number }): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4.6 8.1h14.8M9.1 8.1v10.2M15 8.1v10.2M15 8.1c0-2.1.85-3.15 2.4-3.15"
        stroke="currentColor"
        strokeWidth="2.15"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function PiLogoTile({ size = 38, radius = 11 }: { size?: number; radius?: number }): React.JSX.Element {
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        display: 'grid',
        placeItems: 'center',
        color: '#fff',
        background: 'linear-gradient(145deg,#7c5cff,#a855f7 60%,#ec4899)',
        boxShadow: '0 4px 12px rgba(110,86,207,.28)',
        flex: '0 0 auto'
      }}
    >
      <PiMark size={Math.round(size * 0.56)} />
    </div>
  )
}
