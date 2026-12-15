// hqvm dashboard, the pure half: state -> screen. Nothing here calls an op or keeps time,
// so a test can draw any state with hqtui's renderToText and read it back.
import { Attr, elevate, stringWidth, stripAnsi, widgets } from '@profullstack/hqtui';
import type { Color, Container, KeyEvent, PixelImage, Span, TextEditState, Theme } from '@profullstack/hqtui';
import type { Snapshot, VmInfo } from './core.ts';

export interface HostInfo {
  hostname: string; kvm: boolean; qemu: string | null; cpus: number; memoryMb: number; freeMemoryMb: number;
  load: number[]; vms: number; running: number;
}
export interface Sample { ts: number; cpuPct: number; rssMb: number }
/** One row of a picker. `value: null` is "none". */
export interface Choice { label: string; hint?: string; value: string | null }
export type ToggleField = 'uefi' | 'compat' | 'start';

export interface CreateForm {
  kind: 'create';
  /** 0 name, 1 ISO, 2 cpus, 3 memory, 4 disk, 5 UEFI, 6 compat, 7 start now, 8 Create, 9 Cancel. */
  focus: number;
  name: TextEditState; cpus: TextEditState; memoryMb: TextEditState; diskGb: TextEditState;
  isos: Choice[]; iso: number; isoHover: number;
  uefi: boolean; compat: boolean; start: boolean;
  error: string;
}
export type Modal =
  | { kind: 'help' }
  | { kind: 'confirm'; title: string; message: string; yes: string; danger: boolean; focus: number; run: () => void }
  | { kind: 'prompt'; title: string; label: string; hint: string; field: TextEditState; error: string; submit: (value: string) => string | void }
  | { kind: 'picker'; title: string; hint: string; items: Choice[]; selected: number; hovered: number; pick: (choice: Choice) => void }
  | CreateForm
  | { kind: 'screen'; name: string; image: PixelImage | null; error: string; shots: number };

export interface Toast { text: string; kind: 'ok' | 'error' | 'info' }
export interface Job { id: number; label: string }

export interface TuiState {
  where: string;
  loaded: boolean;
  /** Why the last refresh failed, or ''. */
  error: string;
  host: HostInfo | null;
  vms: VmInfo[];
  /** Selected VM, by name so it survives the list changing under it. */
  selected: string | null;
  hovered: number;
  hoverAction: string | null;
  history: Record<string, Sample[]>;
  /** Which VM `snapshots` and `serial` belong to. */
  detailFor: string | null;
  snapshots: Snapshot[];
  serial: string;
  jobs: Job[];
  toast: Toast | null;
  modal: Modal | null;
}

/** Everything the screen can ask for. A click and its key go through the same handler. */
export interface Handlers {
  select(index: number): void;
  hoverRow(index: number | null): void;
  /** Same as pressing the key: "s", "K", "?", "n"... */
  action(key: string): void;
  hoverAction(id: string): void;
  modalKey(event: KeyEvent): void;
  closeModal(): void;
  confirm(yes: boolean): void;
  submit(): void;
  pick(index: number): void;
  hoverPick(index: number | null): void;
  movePick(delta: number): void;
  formFocus(field: number): void;
  formToggle(field: ToggleField): void;
  formIso(index: number): void;
  formIsoHover(index: number | null): void;
}

export function emptyState(where: string): TuiState {
  return {
    where, loaded: false, error: '', host: null, vms: [], selected: null, hovered: -1, hoverAction: null,
    history: {}, detailFor: null, snapshots: [], serial: '', jobs: [], toast: null, modal: null,
  };
}

export interface ActionDef { key: string; label: string; help: string; danger?: boolean; global?: boolean }
export const ACTIONS: ActionDef[] = [
  { key: 's', label: 'Start', help: 'start the VM' },
  { key: 'x', label: 'Stop', help: 'shut down gracefully (ACPI)' },
  { key: 'K', label: 'Kill', help: 'power off immediately', danger: true },
  { key: 'p', label: 'Pause', help: 'pause, or resume a paused VM' },
  { key: 'r', label: 'Reset', help: 'hard reset' },
  { key: 'd', label: 'Delete', help: 'delete the VM and its disk (asks first)', danger: true },
  { key: 'i', label: 'ISO', help: 'attach an ISO' },
  { key: 'e', label: 'Eject', help: 'eject the ISO' },
  { key: 'S', label: 'Snapshot', help: 'create a snapshot' },
  { key: 'R', label: 'Restore', help: 'roll back to a snapshot' },
  { key: 'c', label: 'Clone', help: 'copy a stopped VM to a new name' },
  { key: 't', label: 'Type', help: 'type text into the VM' },
  { key: 'v', label: 'Screen', help: 'view the VM screen' },
  { key: 'n', label: 'New', help: 'create a VM', global: true },
  { key: '?', label: 'Help', help: 'this list', global: true },
  { key: 'q', label: 'Quit', help: 'quit (also Ctrl+C)', global: true },
];

export function selectedVm(state: TuiState): VmInfo | null {
  return state.vms.find((v) => v.name === state.selected) ?? null;
}

/** Why an action cannot run on this VM right now, or '' when it can. */
export function disabledReason(key: string, vm: VmInfo | null): string {
  const def = ACTIONS.find((a) => a.key === key);
  if (!def || def.global) return '';
  if (!vm) return 'No VM selected. Press n to create one.';
  const up = vm.state !== 'stopped';
  if (key === 's' && up) return `${vm.name} is already ${vm.state}`;
  if ('xKprtv'.includes(key) && !up) return `${vm.name} is not running`;
  if (key === 'e' && !vm.iso) return `${vm.name} has no ISO attached`;
  if (key === 'c' && up) return `stop ${vm.name} before cloning it`;
  return '';
}

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  const units = ['B', 'K', 'M', 'G', 'T'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)}${units[i]}`;
}
export const fmtMb = (mb: number) => (mb >= 1024 ? `${+(mb / 1024).toFixed(1)}G` : `${Math.round(mb)}M`);
const baseName = (p: string | null) => (p ? p.split('/').pop() || p : '');
const ports = (vm: VmInfo) => vm.forwards.map((f) => `${f.host}>${f.guest}`).join(' ');
const lastSample = (state: TuiState, name: string): Sample | undefined => { const h = state.history[name]; return h && h[h.length - 1]; };

function stateColor(theme: Theme, s: string): Color {
  return s === 'running' ? theme.success : s === 'paused' ? theme.warning : theme.muted;
}
function uptime(startedAt: string | null): string {
  if (!startedAt) return '';
  const sec = Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000));
  if (!Number.isFinite(sec)) return '';
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m` : `${sec}s`;
}

/** Serial output as plain lines: no escape sequences, no control characters. */
export function serialLines(text: string): string[] {
  const lines = stripAnsi(text).split('\n').map((l) => {
    const cr = l.replace(/\r+$/, '');
    return cr.slice(cr.lastIndexOf('\r') + 1).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').replace(/\t/g, '  ');
  });
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return lines;
}

// ------------------------------------------------------------------ main screen

/** The whole screen for one state. */
export function view(ui: Container, state: TuiState, h: Handlers): void {
  header(ui, state);
  const vm = selectedVm(state);
  const tableRows = Math.max(5, Math.min(state.vms.length + 3, Math.floor(ui.height * 0.4)));
  if (ui.width >= 110) {
    ui.row({ size: 'fill' }, (row) => {
      row.column({ size: '58%' }, (left) => {
        vmTable(left, state, h, tableRows);
        serialPanel(left, state, vm, 'fill');
      });
      row.column({ size: 'fill' }, (right) => {
        detailPanel(right, state, vm);
        const g = ui.height >= 34 ? 8 : 6;
        graphPanels(right, state, vm, g);
      });
    });
  } else {
    vmTable(ui, state, h, Math.min(tableRows, 8));
    ui.row({ size: 'fill' }, (row) => {
      row.column({ size: '55%' }, (left) => detailPanel(left, state, vm));
      row.column({ size: 'fill' }, (right) => graphPanels(right, state, vm, 'fill'));
    });
    if (ui.height >= 30) serialPanel(ui, state, vm, Math.max(5, Math.floor(ui.height * 0.2)));
  }
  statusLine(ui, state);
  actionBar(ui, state, h, vm);
  if (state.modal) modalView(ui, state, state.modal, h);
}

function header(ui: Container, state: TuiState): void {
  const t = ui.theme;
  const host = state.host;
  const sep: Span = { text: ui.width < 110 ? ' │ ' : '  │  ', fg: t.border };
  const kv = (label: string, value: string, fg: Color = t.foreground): Span[] => [{ text: `${label} `, fg: t.muted }, { text: value, fg, bold: true }];
  const narrow = ui.width < 110;
  const spans: Span[] = [];
  if (!host) spans.push({ text: state.error ? `cannot reach ${state.where}: ${state.error}` : 'connecting…', fg: state.error ? t.danger : t.muted });
  else {
    if (state.error) spans.push({ text: `refresh failed: ${state.error}`, fg: t.danger, bold: true }, sep);
    spans.push({ text: `${host.running} running of ${host.vms}`, fg: host.running ? t.success : t.muted, bold: true }, sep);
    spans.push(...kv('host', host.hostname), sep);
    spans.push(...kv('KVM', host.kvm ? 'yes' : 'no', host.kvm ? t.success : t.warning), sep);
    spans.push(...kv('QEMU', host.qemu ? (/(\d+\.\d+(\.\d+)?)/.exec(host.qemu)?.[1] ?? host.qemu) : 'missing', host.qemu ? t.foreground : t.danger), sep);
    spans.push(...kv('load', host.load.map((n) => n.toFixed(2)).join(' ')), sep);
    spans.push(...kv('mem free', `${fmtMb(host.freeMemoryMb)} of ${fmtMb(host.memoryMb)}`));
  }
  ui.panel({ title: ' hqvm ', subtitle: ` ${state.where} `, size: narrow ? 4 : 3 }, (p) => p.text(spans, { wrap: narrow }));
}

interface VmRow { name: string; state: string; cpus: string; mem: string; disk: string; iso: string; ports: string; cpu: string }

function vmTable(ui: Container, state: TuiState, h: Handlers, size: number): void {
  const t = ui.theme;
  const rows: VmRow[] = state.vms.map((vm) => {
    const s = lastSample(state, vm.name);
    return {
      name: vm.name, state: vm.state, cpus: String(vm.cpus), mem: fmtMb(vm.memoryMb),
      disk: `${fmtBytes(vm.diskBytes)}/${vm.diskGb}G`, iso: baseName(vm.iso) || '-', ports: ports(vm) || '-',
      cpu: vm.state === 'stopped' || !s ? '-' : `${s.cpuPct.toFixed(1)}%`,
    };
  });
  const selected = state.vms.findIndex((v) => v.name === state.selected);
  ui.panel({ title: ' VMs ', subtitle: state.vms.length ? ` ${state.vms.length} ` : undefined, size }, (p) => {
    if (!rows.length) {
      p.text(state.loaded ? 'No VMs yet. Press n (or click New) to create one.' : 'Loading…', { fg: t.muted });
      return;
    }
    // The table scrolls itself to keep the selection visible; remember where it
    // put the first row so a click on a visible row names the right VM.
    let first = 0, seen = false;
    // hqtui's table squeezes the last columns when the row is too wide, and the
    // last one here is the live CPU%. So the widths are worked out here: the
    // ISO column takes what is left and goes first when there is no room.
    const nameW = Math.min(24, Math.max(8, ...rows.map((r) => stringWidth(r.name))));
    let portsW = Math.min(24, Math.max(9, ...rows.map((r) => stringWidth(r.ports))));
    const avail = p.width - 1;
    const rest = nameW + 8 + 4 + 6 + 11 + 6;
    const isoW = avail - rest - portsW - 7;
    if (isoW < 8) portsW = Math.max(5, Math.min(portsW, avail - rest - 6));
    p.table<VmRow>({
      rows, selected, hovered: state.hovered, followSelection: true, scrollbar: true, size: 'fill',
      columns: [
        { key: 'name', title: 'NAME', width: nameW },
        { key: 'state', title: 'STATE', width: 8, color: (r) => stateColor(t, r.state) },
        { key: 'cpus', title: 'CPUS', width: 4, align: 'right' },
        { key: 'mem', title: 'MEM', width: 6, align: 'right' },
        { key: 'disk', title: 'DISK', width: 11, align: 'right' },
        ...(isoW >= 8 ? [{ key: 'iso', title: 'ISO', width: isoW }] : []),
        { key: 'ports', title: 'PORTS', width: portsW },
        { key: 'cpu', title: 'CPU%', width: 6, align: 'right' as const, color: (r: VmRow) => (r.cpu === '-' ? t.muted : t.accent) },
      ],
      onRow: (_r, index) => { if (!seen) { first = index; seen = true; } },
      onSelectRow: (row) => h.select(first + row),
      onHoverRow: (row) => h.hoverRow(row === null ? null : first + row),
      onScroll: (delta) => h.select(Math.max(0, Math.min(state.vms.length - 1, selected + delta))),
    });
  });
}

function detailPanel(ui: Container, state: TuiState, vm: VmInfo | null): void {
  const t = ui.theme;
  ui.panel({ title: vm ? ` ${vm.name} ` : ' VM ', titleColor: vm ? stateColor(t, vm.state) : undefined, size: 'fill' }, (p) => {
    if (!vm) { p.text('Select a VM to see its details.', { fg: t.muted }); return; }
    const s = lastSample(state, vm.name);
    const up = vm.state !== 'stopped';
    p.keyValues([
      { label: 'State', value: `${vm.state}${up ? ` (${vm.accel}${vm.pid ? `, pid ${vm.pid}` : ''})` : ''}`, color: stateColor(t, vm.state) },
      { label: 'CPUs', value: `${vm.cpus}${up && s ? `   ${s.cpuPct.toFixed(1)}% now` : ''}` },
      { label: 'Memory', value: `${fmtMb(vm.memoryMb)}${up && s ? `   ${fmtMb(s.rssMb)} resident` : ''}` },
      { label: 'Disk', value: `${fmtBytes(vm.diskBytes)} used of ${vm.diskGb}G` },
      { label: 'ISO', value: baseName(vm.iso) || 'none', color: vm.iso ? undefined : t.muted },
      { label: 'Boot', value: `${vm.boot}, ${vm.firmware}${vm.compat ? ', compat' : ''}` },
      ...(up && vm.startedAt ? [{ label: 'Uptime', value: uptime(vm.startedAt) }] : []),
      { label: 'Forwards', value: vm.forwards.length ? '' : 'none', color: t.muted },
    ]);
    for (const f of vm.forwards) p.text(`  127.0.0.1:${f.host} -> ${f.guest}${f.proto && f.proto !== 'tcp' ? `/${f.proto}` : ''}`, { fg: t.info, wrap: false });
    if (vm.notes) p.text([{ text: 'Notes  ', fg: t.muted }, { text: vm.notes }]);
    const snaps = state.detailFor === vm.name ? state.snapshots : [];
    p.text([{ text: 'Snapshots  ', fg: t.muted }, { text: snaps.length ? String(snaps.length) : 'none', fg: snaps.length ? t.foreground : t.muted }], { wrap: false });
    for (const sn of snaps) {
      p.text([
        { text: `  ${sn.name}`, fg: t.accent }, { text: `  ${sn.date.slice(0, 16).replace('T', ' ')}`, fg: t.muted },
        ...(sn.vmStateBytes ? [{ text: `  +${fmtBytes(sn.vmStateBytes)} memory`, fg: t.muted }] : []),
      ], { wrap: false });
    }
  });
}

function graphPanels(ui: Container, state: TuiState, vm: VmInfo | null, size: number | string): void {
  const t = ui.theme;
  const hist = vm && vm.state !== 'stopped' ? state.history[vm.name] ?? [] : [];
  const last = hist[hist.length - 1];
  const idle = (p: Container) => p.text(vm ? 'not running' : '', { fg: t.muted });
  ui.panel({ title: ' CPU ', subtitle: last ? ` ${last.cpuPct.toFixed(1)}% ` : undefined, size }, (p) => {
    if (!hist.length) return void idle(p);
    const top = Math.max(100, ...hist.map((x) => x.cpuPct));
    p.graph({ values: hist.map((x) => x.cpuPct), min: 0, max: Math.ceil(top / 100) * 100, fill: true, color: t.graph[0] ?? t.accent });
  });
  ui.panel({ title: ' Memory ', subtitle: last && vm ? ` ${fmtMb(last.rssMb)} of ${fmtMb(vm.memoryMb)} ` : undefined, size }, (p) => {
    if (!hist.length || !vm) return void idle(p);
    p.graph({ values: hist.map((x) => x.rssMb), min: 0, max: Math.max(vm.memoryMb, ...hist.map((x) => x.rssMb)), fill: true, color: t.graph[1] ?? t.info });
  });
}

function serialPanel(ui: Container, state: TuiState, vm: VmInfo | null, size: number | string): void {
  const t = ui.theme;
  ui.panel({ title: ' Serial console ', subtitle: vm ? ` ${vm.name} ` : undefined, size }, (p) => {
    const lines = vm && state.detailFor === vm.name ? serialLines(state.serial) : [];
    if (!lines.length) { p.text(vm ? 'No serial output yet.' : '', { fg: t.muted }); return; }
    p.log({ entries: lines.map((message) => ({ message })), follow: true, size: 'fill' });
  });
}

function statusLine(ui: Container, state: TuiState): void {
  const t = ui.theme;
  const toast = state.toast;
  const color = !toast ? t.muted : toast.kind === 'error' ? t.danger : toast.kind === 'ok' ? t.success : t.info;
  const mark = !toast ? '' : toast.kind === 'error' ? '✗ ' : toast.kind === 'ok' ? '✓ ' : '';
  ui.row({ size: 1, gap: 2, padding: [0, 1] }, (row) => {
    if (state.jobs.length) {
      const label = state.jobs.map((j) => j.label).join(', ');
      row.spinner({ label, color: t.accent, labelColor: t.foreground, size: Math.min(stringWidth(label) + 3, Math.floor(ui.width / 2)) });
    }
    if (toast) row.text(mark + toast.text, { fg: color, bold: toast.kind === 'error', wrap: false, size: 'fill' });
    else if (!state.jobs.length) row.text('↑/↓ or click selects a VM · every action below works by key or click', { fg: t.muted, wrap: false, size: 'fill' });
  });
}

interface BarItem { def: ActionDef; label: string; off: boolean; width: number }
function barItems(vm: VmInfo | null): BarItem[] {
  return ACTIONS.map((def) => {
    const label = def.key === 'p' && vm?.state === 'paused' ? 'Resume' : def.label;
    return { def, label, off: !!disabledReason(def.key, vm), width: stringWidth(def.key) + stringWidth(label) + 5 };
  });
}
/** Where each bar item goes when the bar wraps at `width`. */
function barLayout(items: BarItem[], width: number): { x: number; y: number }[] {
  let x = 1, y = 0;
  return items.map((it) => {
    if (x > 1 && x + it.width > width - 1) { x = 1; y++; }
    const at = { x, y };
    x += it.width;
    return at;
  });
}

/** Every action as a key cap + label. Click one and it does what its key does. */
function actionBar(ui: Container, state: TuiState, h: Handlers, vm: VmInfo | null): void {
  const t = ui.theme;
  const items = barItems(vm);
  const at = barLayout(items, ui.width);
  const rows = (at[at.length - 1]?.y ?? 0) + 1;
  ui.draw((s) => {
    const bg = elevate(t, 0.04);
    s.fill({ bg });
    const origin = s.hitRect();
    items.forEach((it, i) => {
      const { x, y } = at[i];
      if (y >= s.height) return;
      const hot = !it.off && state.hoverAction === it.def.key;
      const capBg = it.off ? elevate(t, 0.12) : it.def.danger ? t.danger : it.def.global ? t.secondary : t.accent;
      const capW = s.text(x, y, ` ${it.def.key} `, { fg: it.off ? t.muted : t.background, bg: capBg, attrs: Attr.Bold });
      s.text(x + capW, y, ` ${it.label} `, { fg: it.off ? t.muted : t.foreground, bg: hot ? elevate(t, 0.22) : bg, attrs: hot ? Attr.Bold : 0 });
      ui.ctx.hit({
        rect: { x: origin.x + x, y: origin.y + y, width: it.width, height: 1 },
        onClick: () => h.action(it.def.key),
        onHover: () => h.hoverAction(it.def.key),
      });
    });
  }, { size: rows });
}

// ------------------------------------------------------------------ modals

interface ModalButton { id: string; label: string; variant?: 'primary' | 'success' | 'warning' | 'danger' | 'ghost'; focused?: boolean; onPress: () => void }

/** A centred row of buttons that answer the mouse and light up under it. */
function buttonRow(ui: Container, state: TuiState, h: Handlers, buttons: ModalButton[]): void {
  ui.row({ size: 1, gap: 2 }, (row) => {
    row.spacer('fill');
    for (const b of buttons) {
      const width = stringWidth(b.label) + 4;
      row.draw((s) => {
        widgets.drawButton(s, { label: b.label, variant: b.variant, focused: b.focused || state.hoverAction === b.id, width });
        row.ctx.hit({ rect: s.hitRect(), onClick: () => b.onPress(), onHover: () => h.hoverAction(b.id) });
      }, { size: width });
    }
    row.spacer('fill');
  });
}

/** First visible row of a list `capacity` tall that keeps `selected` roughly centred. */
export function listOffset(selected: number, capacity: number, total: number): number {
  return Math.max(0, Math.min(selected - Math.floor(capacity / 2), total - capacity));
}

function modalView(ui: Container, state: TuiState, m: Modal, h: Handlers): void {
  const t = ui.theme;
  const base = { onDismiss: () => h.closeModal(), onKey: (e: KeyEvent) => h.modalKey(e) };

  if (m.kind === 'help') {
    ui.modal({ ...base, title: ' Keys ', width: 62, height: Math.min(ACTIONS.length + 9, ui.height - 2) }, (b) => {
      b.keyValues([
        { label: '↑ ↓ j k', value: 'select a VM (or click its row)' },
        ...ACTIONS.map((a) => ({ label: a.key, value: a.help, labelColor: a.danger ? t.danger : t.accent })),
        { label: 'Ctrl+C', value: 'quit' },
      ], { labelWidth: 9, labelColor: t.accent, spread: false, size: 'fill' });
      b.text('Every action is also a button on the bottom bar.', { fg: t.muted });
      buttonRow(b, state, h, [{ id: 'm:close', label: 'Close', variant: 'primary', focused: true, onPress: () => h.closeModal() }]);
    });
    return;
  }

  if (m.kind === 'confirm') {
    ui.modal({ ...base, title: ` ${m.title} `, width: 58, height: 10, color: m.danger ? t.danger : undefined }, (b) => {
      b.text(m.message, { wrap: true, size: 'fill' });
      buttonRow(b, state, h, [
        { id: 'm:yes', label: m.yes, variant: m.danger ? 'danger' : 'primary', focused: m.focus === 0, onPress: () => h.confirm(true) },
        { id: 'm:no', label: 'Cancel', variant: 'ghost', focused: m.focus === 1, onPress: () => h.confirm(false) },
      ]);
      b.text('y / n, or ←/→ and Enter', { fg: t.muted, align: 'center' });
    });
    return;
  }

  if (m.kind === 'prompt') {
    ui.modal({ ...base, title: ` ${m.title} `, width: 64, height: 10 }, (b) => {
      b.textInput({ label: m.label, value: m.field.value, cursor: m.field.cursor, focused: true });
      b.text(m.error || m.hint, { fg: m.error ? t.danger : t.muted, size: 'fill' });
      buttonRow(b, state, h, [
        { id: 'm:ok', label: 'OK', variant: 'primary', onPress: () => h.submit() },
        { id: 'm:cancel', label: 'Cancel', variant: 'ghost', onPress: () => h.closeModal() },
      ]);
    });
    return;
  }

  if (m.kind === 'picker') {
    const capacity = Math.max(1, Math.min(m.items.length, ui.height - 10));
    const offset = listOffset(m.selected, capacity, m.items.length);
    ui.modal({ ...base, title: ` ${m.title} `, width: 70, height: capacity + 7 }, (b) => {
      b.text(m.hint, { fg: t.muted, wrap: false });
      b.list({
        items: m.items.map(choiceItem), selected: m.selected, hovered: m.hovered, offset, scrollbar: true, size: capacity,
        onSelectRow: (row) => h.pick(offset + row),
        onHoverRow: (row) => h.hoverPick(row === null ? null : offset + row),
        onScroll: (delta) => h.movePick(delta),
      });
      b.spacer(1);
      buttonRow(b, state, h, [
        { id: 'm:ok', label: 'Choose', variant: 'primary', onPress: () => h.submit() },
        { id: 'm:cancel', label: 'Cancel', variant: 'ghost', onPress: () => h.closeModal() },
      ]);
    });
    return;
  }

  if (m.kind === 'create') { createForm(ui, state, m, h, base); return; }

  // The VM's screen, two pixels to a cell.
  ui.modal({ ...base, title: ` ${m.name} screen `, width: Math.min(ui.width - 2, 132), height: ui.height - 2 }, (b) => {
    if (m.image) b.image(m.image, { size: 'fill' });
    else b.text(m.error || 'Taking a screenshot…', { fg: m.error ? t.danger : t.muted, size: 'fill' });
    b.text(m.error && m.image ? m.error : `refreshes every 2s · ${m.image ? `${m.image.width}×${m.image.height} · ` : ''}r refresh now · t type text · Esc close`, { fg: m.error && m.image ? t.danger : t.muted, wrap: false, align: 'center' });
  });
}

const choiceItem = (c: Choice) => ({ label: c.hint ? `${c.label}  (${c.hint})` : c.label });

function createForm(ui: Container, state: TuiState, m: CreateForm, h: Handlers, base: { onDismiss: () => void; onKey: (e: KeyEvent) => void }): void {
  const t = ui.theme;
  const capacity = Math.max(2, Math.min(m.isos.length, 8, ui.height - 19));
  const offset = listOffset(m.iso, capacity, m.isos.length);
  const input = (b: Container, index: number, label: string, field: TextEditState, placeholder: string) => {
    b.box({ size: 1, padding: 0, onClick: () => h.formFocus(index) }, (row) => {
      row.textInput({ label: label.padEnd(10), value: field.value, cursor: field.cursor, focused: m.focus === index, placeholder });
    });
  };
  const toggle = (b: Container, index: number, field: ToggleField, label: string) => {
    b.checkbox({ label, checked: m[field], focused: m.focus === index, onToggle: () => h.formToggle(field) });
  };
  ui.modal({ ...base, title: ' New VM ', width: 72, height: capacity + 15 }, (b) => {
    input(b, 0, 'Name', m.name, 'a-z, 0-9, dot, dash, underscore');
    b.text([{ text: 'ISO       ', fg: m.focus === 1 ? t.accent : t.muted, bold: m.focus === 1 }, { text: '↑/↓ or click; catalog entries download on create', fg: t.muted }], { wrap: false });
    b.list({
      items: m.isos.map(choiceItem), selected: m.iso, hovered: m.isoHover, offset, scrollbar: true, size: capacity,
      onSelectRow: (row) => h.formIso(offset + row),
      onHoverRow: (row) => h.formIsoHover(row === null ? null : offset + row),
      onScroll: (delta) => h.formIso(Math.max(0, Math.min(m.isos.length - 1, m.iso + delta))),
    });
    input(b, 2, 'CPUs', m.cpus, '2');
    input(b, 3, 'Memory MB', m.memoryMb, '2048');
    input(b, 4, 'Disk GB', m.diskGb, '20');
    toggle(b, 5, 'uefi', 'UEFI firmware');
    toggle(b, 6, 'compat', 'Compat hardware (SATA, e1000, std VGA: Windows installers)');
    toggle(b, 7, 'start', 'Start now');
    b.text(m.error || 'Tab/↑/↓ move · Space toggles · Enter creates · Esc cancels', { fg: m.error ? t.danger : t.muted, wrap: false });
    buttonRow(b, state, h, [
      { id: 'm:ok', label: 'Create', variant: 'success', focused: m.focus === 8, onPress: () => h.submit() },
      { id: 'm:cancel', label: 'Cancel', variant: 'ghost', focused: m.focus === 9, onPress: () => h.closeModal() },
    ]);
  });
}
