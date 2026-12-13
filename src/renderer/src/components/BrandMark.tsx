// The same paths draw the opening sequence and the resting 30px title-bar mark.
// Each stroke has unit length, so the timing never needs a layout measurement.
export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 256 256" width="30" height="30" fill="#121112"
        strokeLinecap="round" strokeLinejoin="round" focusable="false">
        <rect className="brand-tile" x="8" y="11" width="239" height="235" rx="40" />
        <path className="brand-whale" pathLength="1" fill="#f5f4f5"
          d="M122 120 C122 108 121 102 108 96 C92 89 72 91 55 100
             C33 111 21 137 30 156 C42 181 74 195 105 195
             C140 195 172 177 185 151 C196 130 195 118 204 116
             C222 111 233 93 229 74 C216 87 202 76 191 95
             C184 78 169 86 158 73 C151 86 155 106 178 114
             C187 117 180 136 169 135 Q157 135 142 113 L141 135
             Q123 140 122 120 Z" />
        <path className="brand-band" pathLength="1" fill="#f5f4f5"
          d="M80 90 C90 78 115 78 128 88 Q142 99 139 131 L128 128
             C130 106 126 97 114 91 Q101 84 80 90 Z" />
        <g stroke="#121112">
          <ellipse className="brand-ear" pathLength="1" cx="125.5" cy="137" rx="16" ry="17"
            transform="rotate(24 125.5 137)" />
          <path className="brand-mic" pathLength="1" fill="none" strokeWidth="7"
            d="M119 146 Q112 163 92 162.5" />
          <path className="brand-tip" pathLength="1" strokeWidth="12" d="M91 163 H84" />
          <circle className="brand-eye" cx="81.5" cy="136" r="7.5" stroke="none" />
          <path className="brand-smile" pathLength="1" fill="none" strokeWidth="5"
            d="M40 153.5 Q52 160 63 152.5" />
        </g>
      </svg>
    </span>
  )
}
