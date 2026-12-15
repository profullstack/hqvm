import React from 'react';
import { Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { c } from './theme';

/** A small area + line chart. `max` fixes the top of the scale; otherwise it fits the data. */
export function Sparkline({ label, values, color, format, max, height = 56 }: { label: string; values: number[]; color: string; format: (n: number) => string; max?: number; height?: number }) {
  const W = 300, H = height, pad = 3;
  const last = values[values.length - 1];
  const top = Math.max(max ?? 0, ...values, 1e-9);
  const pts = values.map((v, i) => [values.length < 2 ? W / 2 : (i / (values.length - 1)) * W, H - pad - (Math.max(0, v) / top) * (H - pad * 2)] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  return (
    <View style={{ flex: 1, minWidth: 140 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
        <Text style={{ color: c.dim, fontSize: 12 }}>{label}</Text>
        <Text style={{ color: c.text, fontSize: 12, fontVariant: ['tabular-nums'] }}>{last === undefined ? 'no data' : format(last)}</Text>
      </View>
      <View style={{ height: H, backgroundColor: c.bg, borderRadius: 6, overflow: 'hidden' }}>
        {pts.length > 1 && (
          <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            <Path d={`${line} L${W} ${H} L0 ${H} Z`} fill={color} fillOpacity={0.15} />
            <Path d={line} stroke={color} strokeWidth={1.5} fill="none" vectorEffect="non-scaling-stroke" />
          </Svg>
        )}
      </View>
      <Text style={{ color: c.dim, fontSize: 10, marginTop: 2 }}>scale 0 to {format(top)}</Text>
    </View>
  );
}
