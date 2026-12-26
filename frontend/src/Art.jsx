const paths = {
  home: 'M2 13h4l3-9 5 16 3-9 2 2h3',
  card: 'M4 4h16v16H4zM4 10h16M10 10v10',
  cup: 'M7 3h10v6a5 5 0 0 1-10 0zM7 5H3q0 6 5 6M17 5h4q0 6-5 6M12 14v6M7 21h10',
  chat: 'M21 11a9 8 0 0 1-9 8H9l-6 2 1.5-5A9 8 0 1 1 21 11ZM8 11h.1M12 11h.1M16 11h.1',
  stars: 'M10 4q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9ZM19 2v6M16 5h6',
  user: 'M4 21v-2a8 6 0 0 1 16 0v2M16 7a4 4 0 1 0-8 0 4 4 0 1 0 8 0',
  send: 'M3 4l19 8-19 8 3-8-3-8ZM6 12h15',
  target: 'M21 12a9 9 0 1 1-9-9M17 12a5 5 0 1 1-5-5M12 12l9-9M21 7h-4V3',
  close: 'M5 5l14 14M19 5 5 19',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M9 9a3 3 0 1 1 4 3q-1 .5-1 2M12 17h.1',
  lock: 'M5 10h14v11H5ZM8 10V7a4 4 0 1 1 8 0v3M12 14v3',
}
export function Icon({ name, size = 18 }) {
  return (
    <svg
      width={size}
      height={size}
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  )
}
export function Brand() {
  return (
    <div className="brand">
      <svg width="41" height="36" viewBox="0 0 44 36" aria-hidden="true">
        <path stroke="#2353ed" strokeWidth="3" strokeLinecap="round" d="M3 17h16M8 10h13M5 24h16" />
        <circle cx="26" cy="17.5" r="16" fill="#2353ed" />
        <path d="M15 30q14-7 16-28" fill="none" stroke="white" strokeWidth="2.5" />
        <path
          d="M19 32Q32 24 35 4M13 27Q25 20 27 2"
          stroke="white"
          strokeWidth="1.4"
          strokeDasharray="2.5 2"
          fill="none"
        />
      </svg>
      Krikbuzz<span>Live</span>
    </div>
  )
}
export function Flag({ team }) {
  return (
    <svg className="flag" viewBox="0 0 48 32" aria-hidden="true">
      {team === 'India' ? (
        <>
          <path fill="white" d="M0 0h48v32H0z" />
          <path fill="#ffa349" d="M0 0h48v11H0z" />
          <path fill="#079645" d="M0 21h48v11H0z" />
          <circle cx="24" cy="16" r="4.4" fill="none" stroke="#20348d" />
          {Array.from({ length: 16 }, (_, i) => (
            <path
              key={i}
              stroke="#182980"
              strokeWidth=".46"
              d="M24 16v4"
              transform={'rotate(' + i * 22.5 + ' 24 16)'}
            />
          ))}
        </>
      ) : (
        <>
          <path fill="#1236a3" d="M0 0h48v32H0z" />
          <path stroke="white" strokeWidth="3" d="M0 0l21 14M21 0 0 14" />
          <path stroke="#ee3542" d="M0 0l21 14M21 0 0 14" />
          <path stroke="white" strokeWidth="5" d="M0 7h21M10.5 0v14" />
          <path stroke="#e6273b" strokeWidth="3" d="M0 7h21M10.5 0v14" />
          {[
            [11, 23, 1.5],
            [35, 6],
            [29, 14],
            [41, 12],
            [35, 26],
            [38, 18, 0.6],
          ].map(([x, y, r = 1]) => (
            <path
              key={x + '-' + y}
              fill="white"
              transform={'translate(' + x + ' ' + y + ') scale(' + r + ')'}
              d="M0-2.6.7-1 2.6-.8 1 .5 1.5 2.4 0 1.3-1.5 2.4-1 .5-2.6-.8-.7-1Z"
            />
          ))}
        </>
      )}
    </svg>
  )
}
function Tower({ x, y, size }) {
  return (
    <g transform={'translate(' + x + ' ' + y + ') scale(' + size + ')'}>
      <path
        d="M-7 130-2 0H2l7 130M3 12l-7 12 9 12-10 12 11 12-11 12 11 12-12 12 12 12"
        stroke="#91aacc"
        fill="none"
        strokeWidth="2"
      />
      <g transform="rotate(-8)">
        <rect x="-24" y="-12" width="48" height="24" rx="2" fill="#a6d3fd" />
        {Array.from({ length: 32 }, (_, i) => (
          <circle
            key={i}
            cx={(i % 8) * 6 - 21}
            cy={Math.floor(i / 8) * 6 - 9}
            r="2.5"
            fill="white"
          />
        ))}
      </g>
      <circle r="74" fill="url(#halo)" />
    </g>
  )
}
// A compact original vector stadium; each point of light has a fixed position.
export function Stadium() {
  return (
    <svg
      aria-hidden="true"
      className="stadium"
      viewBox="0 0 700 270"
      preserveAspectRatio="xMaxYMax slice"
    >
      <defs>
        <linearGradient id="sky" x2="0" y2="1">
          <stop stopColor="#142765" />
          <stop offset=".42" stopColor="#3256ae" />
          <stop offset=".66" stopColor="#e49aab" />
          <stop offset="1" stopColor="#172d72" />
        </linearGradient>
        <linearGradient id="shade">
          <stop stopColor="#101b3d" />
          <stop offset=".34" stopColor="#101d43" stopOpacity=".98" />
          <stop offset=".63" stopColor="#12224b" stopOpacity=".73" />
          <stop offset="1" stopColor="#18306b" stopOpacity=".03" />
        </linearGradient>
        <radialGradient id="halo">
          <stop stopColor="white" stopOpacity=".92" />
          <stop stopColor="#a0ceff" offset=".34" stopOpacity=".38" />
          <stop stopColor="#badeff" offset="1" stopOpacity="0" />
        </radialGradient>
        <pattern
          id="grass"
          width="44"
          height="30"
          patternTransform="skewX(-35)"
          patternUnits="userSpaceOnUse"
        >
          <rect width="44" height="30" fill="#28a77d" />
          <rect width="23" height="30" fill="#299775" />
        </pattern>
        <pattern id="fans" width="51" height="17" patternUnits="userSpaceOnUse">
          <rect width="51" height="17" fill="#192f62" />
          {Array.from({ length: 48 }, (_, i) => (
            <rect
              key={i}
              x={(i * 91) % 51}
              y={(i * 29) % 17}
              width={i % 3 ? 1.7 : 3}
              height="1.5"
              opacity={i % 5 ? 0.65 : 1}
              fill={['#77abff', '#f3ab81', '#4971c9', '#fff', '#4060ac'][i % 5]}
            />
          ))}
        </pattern>
      </defs>
      <rect width="700" height="270" fill="url(#sky)" />
      <path fill="#a4ceff" opacity=".19" d="M254 80l308 23-193-7 186 20-263-24ZM571 94l129-14v8Z" />
      {Array.from({ length: 42 }, (_, i) => (
        <circle
          key={i}
          cx={340 + ((i * 193) % 360)}
          cy={(i * 23) % 140}
          r={i % 3 ? 0.6 : 1.25}
          opacity=".65"
          fill="white"
        />
      ))}
      {Array.from({ length: 35 }, (_, i) => (
        <rect
          key={i}
          x={350 + i * 11}
          y={134 - ((i * 17) % 31)}
          width={8 + (i % 8)}
          height="78"
          fill="#354688"
        />
      ))}
      <Tower x={443} y={95} size={0.54} />
      <Tower x={638} y={56} size={1.03} />
      <path
        d="M180 107Q530 208 725 93V270H180"
        fill="url(#fans)"
        stroke="#b2cfff"
        strokeWidth="5"
      />
      {[
        [115, '#223675', 10],
        [143, '#7086cc', 6],
        [150, '#e1efff', 1.7],
        [162, '#132557', 6],
        [177, '#517fc0', 6],
        [181, '#effdff', 1],
      ].map(([y, c, w]) => (
        <path
          key={y}
          d={'M180 ' + y + 'Q530 ' + (y + 101) + ' 725 ' + (y - 14)}
          fill="none"
          stroke={c}
          strokeWidth={w}
        />
      ))}
      <path
        d="M260 133Q526 200 710 102"
        stroke="#ffffff"
        strokeWidth="3.2"
        strokeDasharray="4 5"
        fill="none"
      />
      <ellipse
        cx="445"
        cy="271"
        rx="269"
        ry="55"
        fill="url(#grass)"
        stroke="#a1cbef"
        strokeWidth="5"
      />
      <ellipse
        cx="445"
        cy="273"
        rx="250"
        ry="52"
        fill="none"
        stroke="white"
        opacity=".8"
        strokeWidth="1.6"
      />
      <ellipse
        cx="445"
        cy="273"
        rx="127"
        ry="32"
        fill="none"
        stroke="#ebf4db"
        strokeDasharray="5 4"
      />
      <path d="M449 258h27l-8 12h-36z" fill="#d7bd88" />
      <rect width="700" height="270" fill="url(#shade)" />
    </svg>
  )
}
