// Nikolaus im Schlitten, der in der Weihnachtszeit über das Startbild fährt —
// von links nach rechts aus dem Bild hinaus, dann eine Pause, dann wieder
// (auf Wunsch, 2026-12-10). Reines SVG + CSS-Animation (`.xmas-sleigh` in
// index.css), keine Abhängigkeit vom Strömungsbild darunter.

import type React from 'react'
import { isChristmasSeason } from '../lib/christmas'

/** Ein Rentier im Galopp, Kopf nach rechts; `nose` färbt die Nase. */
function Reindeer({ x, nose }: { x: number; nose: string }) {
  return (
    <g transform={`translate(${x} 0)`} className="xmas-deer">
      {/* Beine (vorne gestreckt, hinten weggestreckt) */}
      <g stroke="#6b4426" strokeWidth="2.6" strokeLinecap="round" fill="none">
        <path d="M6 38 L-2 46" className="xmas-leg-a" />
        <path d="M10 39 L4 49" className="xmas-leg-b" />
        <path d="M26 38 L36 45" className="xmas-leg-a" />
        <path d="M30 37 L40 41" className="xmas-leg-b" />
      </g>
      <ellipse cx="18" cy="33" rx="15" ry="7.5" fill="#8a5a33" />
      <ellipse cx="17" cy="36" rx="9" ry="3.6" fill="#c9a27a" opacity="0.7" />
      <path d="M2 30 Q -4 26 -2 22" stroke="#8a5a33" strokeWidth="2.4" fill="none" strokeLinecap="round" />
      {/* Hals und Kopf */}
      <path d="M29 30 Q 34 22 37 17 L 42 19 Q 38 26 33 34 Z" fill="#8a5a33" />
      <ellipse cx="42" cy="17" rx="6.5" ry="4.2" fill="#8a5a33" transform="rotate(18 42 17)" />
      <circle cx="48" cy="19.5" r="2.4" fill={nose} />
      <circle cx="41" cy="15" r="0.9" fill="#1b1d20" />
      {/* Geweih */}
      <g stroke="#d9c2a0" strokeWidth="1.6" strokeLinecap="round" fill="none">
        <path d="M38 13 Q 35 6 38 1 M36.5 8 L 32 6 M37.5 4 L 34 1.5" />
        <path d="M41 12 Q 42 5 46 2 M42 7 L 46.5 6" />
      </g>
      {/* Geschirr */}
      <path d="M8 29 Q 18 33 28 28" stroke="#d42a2a" strokeWidth="2" fill="none" />
      <circle cx="18" cy="31.5" r="1.4" fill="#f2c94c" />
    </g>
  )
}

/** Gespann: drei Paare, die hintere Reihe dunkler und versetzt; ganz vorn der Leithirsch mit roter Nase. */
const TEAM = [140, 190, 240]

/** Funkelnde Schneeflocken hinter dem Schlitten: feste Pseudozufallswerte (kein Flackern zwischen Renderrunden). */
const FLAKES = (() => {
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  return Array.from({ length: 44 }, (_, i) => ({
    star: i % 3 === 0,
    size: 10 + rnd() * 14,
    y: -24 + rnd() * 50,
    dx: -(120 + rnd() * 260),
    dy: 15 + rnd() * 70,
    delay: -rnd() * 2.4,
    dur: 2 + rnd() * 0.8,
    spin: (rnd() > 0.5 ? 1 : -1) * (90 + rnd() * 180),
  }))
})()

function Flake({ star }: { star: boolean }) {
  return star ? (
    <svg viewBox="-10 -10 20 20">
      <path d="M0 -10 Q 1.4 -1.4 10 0 Q 1.4 1.4 0 10 Q -1.4 1.4 -10 0 Q -1.4 -1.4 0 -10 Z" fill="#fff3c4" />
    </svg>
  ) : (
    <svg viewBox="-10 -10 20 20">
      <g stroke="#f4f9ff" strokeWidth="1.9" strokeLinecap="round">
        {[0, 60, 120].map((r) => (
          <g key={r} transform={`rotate(${r})`}>
            <path d="M0 -9 L0 9 M0 -6 L-2.6 -8.4 M0 -6 L2.6 -8.4 M0 6 L-2.6 8.4 M0 6 L2.6 8.4" />
          </g>
        ))}
      </g>
    </svg>
  )
}

function Sleigh() {
  return (
    <svg className="xmas-sleigh-art" viewBox="-8 -10 306 66" aria-hidden="true">
      {/* hintere Reihe */}
      <g className="xmas-team-back" transform="translate(8 -7)">
        {TEAM.map((x) => (
          <Reindeer key={x} x={x} nose="#8a5a33" />
        ))}
      </g>
      {/* Zügel */}
      <path d="M78 26 Q 120 34 152 30 Q 200 33 252 29" stroke="#d9c2a0" strokeWidth="1.1" fill="none" />
      <path d="M78 24 Q 120 28 160 24 Q 208 26 258 22" stroke="#d9c2a0" strokeWidth="0.8" fill="none" opacity="0.7" />
      {TEAM.map((x, i) => (
        <Reindeer key={x} x={x} nose={i === TEAM.length - 1 ? '#ff3b30' : '#8a5a33'} />
      ))}
      {/* Nikolaus */}
      <ellipse cx="46" cy="22" rx="12" ry="11" fill="#d42a2a" />
      <circle cx="54" cy="10" r="6.2" fill="#f1c7a6" />
      <path d="M48 12 Q 52 24 60 14 Q 58 20 54 22 Q 49 21 48 12 Z" fill="#f4f6f8" />
      <path d="M48 8 Q 52 -2 62 2 Q 58 4 58 8 Z" fill="#d42a2a" />
      <circle cx="62.5" cy="3" r="2.4" fill="#f4f6f8" />
      <rect x="47" y="6.5" width="13" height="3.4" rx="1.7" fill="#f4f6f8" />
      <path d="M54 20 L 70 24" stroke="#d42a2a" strokeWidth="4" strokeLinecap="round" />
      {/* Geschenkesack */}
      <path d="M14 24 Q 10 6 26 6 Q 38 8 36 26 Z" fill="#6f4a2b" />
      <path d="M22 6 L 24 2 L 28 6" stroke="#d9c2a0" strokeWidth="1.4" fill="none" />
      {/* Schlitten */}
      <path d="M4 24 L 76 24 Q 84 24 82 32 Q 78 40 60 40 L 16 40 Q 4 40 4 24 Z" fill="#b51f24" />
      <path d="M8 26 L 74 26" stroke="#f2c94c" strokeWidth="1.4" />
      {/* Kufen */}
      <path d="M10 40 L 10 46 M66 40 L 66 46" stroke="#f2c94c" strokeWidth="2" />
      <path d="M0 47 L 78 47 Q 90 47 90 38" stroke="#f2c94c" strokeWidth="2.4" fill="none" strokeLinecap="round" />
    </svg>
  )
}

export function ChristmasSleigh() {
  if (!isChristmasSeason()) return null
  return (
    <div className="xmas-sleigh" aria-hidden="true">
      <div className="xmas-trail">
        {FLAKES.map((f, i) => (
          <span
            key={i}
            className="xmas-flake"
            style={
              {
                top: `${f.y}px`,
                width: `${f.size}px`,
                height: `${f.size}px`,
                animationDelay: `${f.delay}s`,
                animationDuration: `${f.dur}s`,
                '--dx': `${f.dx}px`,
                '--dy': `${f.dy}px`,
                '--spin': `${f.spin}deg`,
              } as React.CSSProperties
            }
          >
            <Flake star={f.star} />
          </span>
        ))}
      </div>
      <div className="xmas-sleigh-bob">
        <Sleigh />
      </div>
    </div>
  )
}
