'use client';

import { useRef } from 'react';
import { useInView } from 'motion/react';

export function EngineDiagram({ engine }: { engine: 'routing' | 'coordination' }) {
  const diagram = useRef<SVGSVGElement>(null);
  const inView = useInView(diagram);
  const routing = engine === 'routing';
  const paths = routing ? [
    'M100 37 H128 Q141 37 141 50 V93 H172',
    'M100 93 H172',
    'M100 149 H128 Q141 149 141 136 V93 H172',
    'M282 93 H327',
  ] : [
    'M100 93 H119 Q133 93 133 79 V61 H162',
    'M100 93 H119 Q133 93 133 108 V125 H162',
    'M272 61 H298 V93 H327',
    'M272 125 H298 V93 H327',
  ];
  const nodes = routing ? [
    [10, 20, 90, 'Quota'],
    [10, 76, 90, 'Context'],
    [10, 132, 90, 'Task fit'],
    [172, 76, 110, 'Score & rank'],
    [327, 76, 85, 'Assign'],
  ] as const : [
    [10, 76, 90, 'Contract'],
    [162, 44, 110, 'Worker A'],
    [162, 108, 110, 'Worker B'],
    [327, 76, 85, 'Verify'],
  ] as const;

  return <svg className="engine-diagram" ref={diagram} data-running={inView} viewBox="0 0 422 186"
    role="img" aria-label={routing ? 'Quota, context and task fit feed scoring and assignment.' : 'A shared contract defines independent work for two workers, then both results converge at verification.'}>
    {paths.map((path) => <g key={path}>
      <path className="engine-path" d={path} />
      <path className="engine-pulse" d={path} />
    </g>)}
    {nodes.map(([x, y, width, label], index) => <g key={label} className={index === nodes.length - 1 ? 'engine-final' : undefined}>
      <rect x={x} y={y} width={width} height="34" rx="5" />
      <text x={x + width / 2} y={y + 17} textAnchor="middle" dominantBaseline="middle">{label}</text>
    </g>)}
  </svg>;
}
