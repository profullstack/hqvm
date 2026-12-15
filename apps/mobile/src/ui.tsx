// Shared building blocks: buttons, fields, banners, an in-app confirm dialog and the polling hook.
import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { c, stateColor } from './theme';
import type { VmState } from './api';

export function Screen({ children, onRefresh, refreshing }: { children: React.ReactNode; onRefresh?: () => void; refreshing?: boolean }) {
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: c.bg }}
      contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 48, width: '100%', maxWidth: 720, alignSelf: 'center' }}
      keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={c.accent} colors={[c.accent]} progressBackgroundColor={c.card} /> : undefined}
    >
      {children}
    </ScrollView>
  );
}

export const Card = ({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) => <View style={[s.card, style]}>{children}</View>;
export const H = ({ children }: { children: React.ReactNode }) => <Text style={s.h}>{children}</Text>;
export const P = ({ children, dim, style }: { children: React.ReactNode; dim?: boolean; style?: StyleProp<any> }) => <Text style={[{ color: dim ? c.dim : c.text, fontSize: 14, lineHeight: 20 }, style]}>{children}</Text>;
export const Row = ({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) => <View style={[{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }, style]}>{children}</View>;

type Variant = 'primary' | 'default' | 'danger' | 'ghost';
export function Btn({ label, onPress, variant = 'default', disabled, busy, small, testID }: { label: string; onPress: () => void; variant?: Variant; disabled?: boolean; busy?: boolean; small?: boolean; testID?: string }) {
  const bg = variant === 'primary' ? c.accent : variant === 'danger' ? 'transparent' : variant === 'ghost' ? 'transparent' : c.raised;
  const fg = variant === 'primary' ? c.accentText : variant === 'danger' ? c.danger : c.text;
  const border = variant === 'primary' ? c.accent : variant === 'danger' ? c.danger : variant === 'ghost' ? 'transparent' : c.border;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled || !!busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [{ backgroundColor: bg, borderColor: border, borderWidth: 1, borderRadius: 8, paddingHorizontal: small ? 10 : 14, minHeight: small ? 34 : 44, justifyContent: 'center', alignItems: 'center', opacity: disabled || busy ? 0.45 : pressed ? 0.7 : 1 }]}
    >
      {busy ? <ActivityIndicator size="small" color={fg} /> : <Text style={{ color: fg, fontWeight: '600', fontSize: small ? 13 : 15 }}>{label}</Text>}
    </Pressable>
  );
}

export function Field({ label, hint, ...p }: { label: string; hint?: string } & TextInputProps) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ color: c.dim, fontSize: 12 }}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor="#5d6875" autoCapitalize="none" autoCorrect={false} {...p} style={[s.input, p.multiline ? { minHeight: 64, textAlignVertical: 'top' } : null, p.style]} />
      {hint ? <Text style={{ color: c.dim, fontSize: 11 }}>{hint}</Text> : null}
    </View>
  );
}

export function Toggle({ label, hint, value, onValueChange }: { label: string; hint?: string; value: boolean; onValueChange: (v: boolean) => void }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: c.text, fontSize: 14 }}>{label}</Text>
        {hint ? <Text style={{ color: c.dim, fontSize: 11 }}>{hint}</Text> : null}
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={onValueChange} trackColor={{ true: c.accent, false: c.border }} thumbColor="#fff" />
    </View>
  );
}

export function Segmented<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <View style={{ flexDirection: 'row', borderWidth: 1, borderColor: c.border, borderRadius: 8, overflow: 'hidden' }}>
      {options.map((o) => (
        <Pressable key={o.value} accessibilityRole="button" accessibilityState={{ selected: o.value === value }} onPress={() => onChange(o.value)} style={{ flex: 1, minHeight: 40, justifyContent: 'center', alignItems: 'center', backgroundColor: o.value === value ? c.accent : c.raised }}>
          <Text style={{ color: o.value === value ? c.accentText : c.text, fontSize: 13, fontWeight: '600' }}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function Choice({ label, sub, selected, onPress }: { label: string; sub?: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={{ borderWidth: 1, borderColor: selected ? c.accent : c.border, backgroundColor: c.bg, borderRadius: 8, padding: 10 }}>
      <Text style={{ color: selected ? c.accent : c.text, fontSize: 14, fontWeight: '600' }}>{label}</Text>
      {sub ? <Text style={{ color: c.dim, fontSize: 11 }}>{sub}</Text> : null}
    </Pressable>
  );
}

export const Badge = ({ state }: { state: VmState }) => (
  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderColor: stateColor[state], borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 }}>
    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: stateColor[state] }} />
    <Text style={{ color: stateColor[state], fontSize: 12, fontWeight: '600' }}>{state}</Text>
  </View>
);

/** A visible message. Errors are announced to screen readers. */
export function Banner({ kind = 'error', children, onDismiss }: { kind?: 'error' | 'warn' | 'ok' | 'info'; children: React.ReactNode; onDismiss?: () => void }) {
  const col = kind === 'error' ? c.danger : kind === 'warn' ? c.warn : kind === 'ok' ? c.accent : c.blue;
  return (
    <View accessibilityRole={kind === 'error' ? 'alert' : undefined} style={{ borderLeftWidth: 3, borderLeftColor: col, backgroundColor: c.card, borderRadius: 6, padding: 10, flexDirection: 'row', gap: 8 }}>
      <Text style={{ color: kind === 'error' ? c.danger : c.text, flex: 1, fontSize: 13, lineHeight: 18 }}>{children}</Text>
      {onDismiss && <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={onDismiss} hitSlop={10}><Text style={{ color: c.dim, fontSize: 13 }}>Dismiss</Text></Pressable>}
    </View>
  );
}

export const KV = ({ k, v }: { k: string; v: React.ReactNode }) => (
  <View style={{ flexDirection: 'row', gap: 12, paddingVertical: 3 }}>
    <Text style={{ color: c.dim, fontSize: 13, width: 92 }}>{k}</Text>
    <Text selectable style={{ color: c.text, fontSize: 13, flex: 1 }}>{v}</Text>
  </View>
);

// ---- confirm dialog (Alert does nothing on web and cannot do a typed confirm) ----
interface ConfirmOpts { title: string; message?: string; confirmLabel?: string; destructive?: boolean; /** The user must type this exactly. */ typed?: string }
const DialogContext = createContext<((o: ConfirmOpts) => Promise<boolean>) | null>(null);

export function DialogProvider({ children }: { children: React.ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOpts | null>(null);
  const [text, setText] = useState('');
  const resolver = useRef<((v: boolean) => void) | null>(null);
  const confirm = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => { resolver.current?.(false); resolver.current = resolve; setText(''); setOpts(o); }), []);
  const done = (v: boolean) => { resolver.current?.(v); resolver.current = null; setOpts(null); };
  const blocked = !!opts?.typed && text !== opts.typed;
  return (
    <DialogContext.Provider value={confirm}>
      {children}
      <Modal visible={!!opts} transparent animationType="fade" onRequestClose={() => done(false)}>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'center', padding: 24 }}>
          <View style={[s.card, { gap: 12, maxWidth: 440, width: '100%', alignSelf: 'center' }]}>
            <Text accessibilityRole="header" style={{ color: c.text, fontSize: 17, fontWeight: '700' }}>{opts?.title}</Text>
            {opts?.message ? <Text style={{ color: c.dim, fontSize: 14, lineHeight: 20 }}>{opts.message}</Text> : null}
            {opts?.typed ? <Field label={`Type "${opts.typed}" to confirm`} value={text} onChangeText={setText} autoFocus /> : null}
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
              <Btn label="Cancel" onPress={() => done(false)} />
              <Btn label={opts?.confirmLabel || 'OK'} variant={opts?.destructive ? 'danger' : 'primary'} disabled={blocked} onPress={() => done(true)} />
            </View>
          </View>
        </View>
      </Modal>
    </DialogContext.Provider>
  );
}
export function useConfirm() {
  const v = useContext(DialogContext);
  if (!v) throw new Error('useConfirm outside DialogProvider');
  return v;
}

/** Run `fn` now and every `ms` while the screen is focused. Never overlaps itself. */
export function usePoll(fn: () => Promise<void>, ms: number, enabled = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useFocusEffect(
    useCallback(() => {
      if (!enabled) return;
      let live = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tick = async () => {
        try { await ref.current(); } catch { /* fn reports its own errors */ }
        if (live) timer = setTimeout(tick, ms);
      };
      tick();
      return () => { live = false; if (timer) clearTimeout(timer); };
    }, [ms, enabled]),
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: c.card, borderColor: c.border, borderWidth: 1, borderRadius: 10, padding: 14, gap: 10 },
  h: { color: c.dim, fontSize: 12, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase' },
  input: { backgroundColor: c.bg, borderColor: c.border, borderWidth: 1, borderRadius: 8, color: c.text, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, minHeight: 44 },
});
