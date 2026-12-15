// hqvm dashboard: the controller (state, keys, ops, polling) around the pure view in tui-view.ts.
// Every op goes through the same Client the CLI uses, so it drives this machine or a remote server alike.
import { createApp, editText, insertText } from '@profullstack/hqtui';
import type { KeyEvent, TextEditState } from '@profullstack/hqtui';
import type { Client } from './client.ts';
import type { Snapshot, VmInfo } from './core.ts';
import type { CatalogEntry, IsoInfo } from './isos.ts';
import { decodePng } from './tui-png.ts';
import { disabledReason, emptyState, fmtBytes, selectedVm, view } from './tui-view.ts';
import type { Choice, CreateForm, Handlers, Modal, ToggleField, TuiState } from './tui-view.ts';

export { view } from './tui-view.ts';

const POLL_MS = 2000;
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const SNAP_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)) || 'failed';
const field = (value = ''): TextEditState => ({ value, cursor: value.length });
/** The key as the user thinks of it: "K" for Shift+k, "ctrl+c", "down". */
const keyOf = (e: KeyEvent) => (e.ctrl || e.alt ? e.key : e.char && e.char !== ' ' ? e.char : e.name);

export interface Controller {
  state: TuiState;
  handlers: Handlers;
  key(event: KeyEvent): void;
  paste(text: string): void;
  /** The pointer moved; drops a hover nothing claimed during that move. */
  pointerMoved(): void;
  refresh(): Promise<void>;
  /** Resolves when no op is in flight. */
  idle(): Promise<void>;
  start(): void;
  stop(): void;
}

export function createController(client: Client, hooks: { invalidate(): void; quit(): void }): Controller {
  const state = emptyState(client.where);
  const pending = new Set<Promise<void>>();
  let seq = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshing = false, again = false, ticks = 0, snapsStale = true, shooting = false, hoverClaimed = false;
  let isoChoices: Choice[] = [];
  /** A VM being created: select it as soon as it shows up in the list. */
  let wantSelect: string | null = null;

  const changed = () => hooks.invalidate();
  const vmNow = () => selectedVm(state);

  function toast(text: string, kind: 'ok' | 'error' | 'info') {
    state.toast = { text, kind };
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { state.toast = null; changed(); }, kind === 'error' ? 9000 : 4000);
    toastTimer.unref?.();
    changed();
  }

  // ---------------------------------------------------------------- data

  async function loadDetail(force: boolean) {
    const name = state.selected;
    if (!name) { state.detailFor = null; state.snapshots = []; state.serial = ''; return; }
    if (state.detailFor !== name) { state.snapshots = []; state.serial = ''; state.detailFor = name; force = true; }
    const wantSnaps = force || snapsStale;
    const [serial, snaps] = await Promise.all([
      client.call<{ text: string }>('serial', { name, lines: 200 }).catch(() => null),
      wantSnaps ? client.call<Snapshot[]>('snapshots', { name }).catch(() => null) : null,
    ]);
    if (state.selected !== name) return;
    if (serial) state.serial = serial.text ?? '';
    if (snaps) { state.snapshots = snaps; snapsStale = false; }
  }

  async function refresh(): Promise<void> {
    if (refreshing) { again = true; return; }
    refreshing = true;
    try {
      const [stats, vms] = await Promise.all([client.stats(), client.call<VmInfo[]>('list')]);
      state.host = stats.host;
      state.history = stats.history ?? {};
      state.vms = vms;
      state.loaded = true;
      state.error = '';
      if (wantSelect && vms.some((v) => v.name === wantSelect)) { state.selected = wantSelect; wantSelect = null; }
      if (!vms.some((v) => v.name === state.selected)) state.selected = vms[0]?.name ?? null;
      if (state.hovered >= vms.length) state.hovered = -1;
      await loadDetail(false);
    } catch (e) {
      state.error = message(e);
    } finally {
      refreshing = false;
      changed();
      if (again) { again = false; void refresh(); }
    }
  }

  /** Run an op without blocking the screen: a spinner while it runs, a toast when it ends. */
  function run(label: string, op: string, args: Record<string, unknown>, done: string) {
    const job = { id: ++seq, label };
    state.jobs.push(job);
    changed();
    const p: Promise<void> = client.call(op, args).then(
      () => toast(done, 'ok'),
      (e) => toast(`${label} failed: ${message(e)}`, 'error'),
    ).then(() => {
      state.jobs = state.jobs.filter((j) => j.id !== job.id);
      snapsStale = true;
      pending.delete(p);
      return refresh();
    });
    pending.add(p);
  }

  async function loadIsos(): Promise<Choice[]> {
    const [store, catalog] = await Promise.all([
      client.call<IsoInfo[]>('iso_list').catch(() => [] as IsoInfo[]),
      client.call<CatalogEntry[]>('iso_catalog').catch(() => [] as CatalogEntry[]),
    ]);
    isoChoices = [
      ...store.map((i) => ({ label: i.name, hint: i.status === 'downloading' ? `downloading ${Math.round(i.progress ?? 0)}%` : fmtBytes(i.bytes), value: i.name })),
      ...catalog.map((c) => ({ label: c.title, hint: `catalog: ${c.id}`, value: c.id })),
    ];
    return isoChoices;
  }

  async function shoot() {
    const m = state.modal;
    if (!m || m.kind !== 'screen' || shooting) return;
    shooting = true;
    try {
      const shot = await client.call<{ base64: string }>('screenshot', { name: m.name });
      m.image = decodePng(Buffer.from(shot.base64, 'base64'));
      m.error = '';
      m.shots++;
    } catch (e) {
      m.error = message(e);
    } finally {
      shooting = false;
      changed();
    }
  }

  // ---------------------------------------------------------------- modals

  function open(modal: Modal) { state.modal = modal; state.hoverAction = null; changed(); }
  function closeModal() { state.modal = null; state.hoverAction = null; changed(); }

  function openCreate() {
    const none: Choice = { label: 'none', hint: 'empty CD drive', value: null };
    const form: CreateForm = {
      kind: 'create', focus: 0, name: field(), cpus: field('2'), memoryMb: field('2048'), diskGb: field('20'),
      isos: [none, ...isoChoices], iso: 0, isoHover: -1, uefi: false, compat: false, start: true, error: '',
    };
    open(form);
    void loadIsos().then((list) => { if (state.modal === form) { form.isos = [none, ...list]; form.iso = Math.min(form.iso, form.isos.length - 1); changed(); } });
  }

  function submitCreate(m: CreateForm) {
    const name = m.name.value.trim();
    const num = (f: TextEditState, fallback: number) => (f.value.trim() === '' ? fallback : Number(f.value));
    const cpus = num(m.cpus, 2), memoryMb = num(m.memoryMb, 2048), diskGb = num(m.diskGb, 20);
    const fail = (focus: number, error: string) => { m.focus = focus; m.error = error; changed(); };
    if (!NAME_RE.test(name)) return fail(0, 'Name: a-z, 0-9, dot, dash, underscore; start with a letter or digit');
    if (state.vms.some((v) => v.name === name)) return fail(0, `a VM named "${name}" already exists`);
    if (!Number.isInteger(cpus) || cpus < 1) return fail(2, 'CPUs must be a whole number, 1 or more');
    if (!Number.isInteger(memoryMb) || memoryMb < 128) return fail(3, 'Memory must be at least 128 MB');
    if (!Number.isInteger(diskGb) || diskGb < 1) return fail(4, 'Disk must be at least 1 GB');
    const iso = m.isos[m.iso]?.value ?? null;
    closeModal();
    run(`Creating ${name}${iso ? ' (fetches the ISO if needed)' : ''}`, 'create', {
      name, cpus, memoryMb, diskGb, ...(iso ? { iso } : {}), firmware: m.uefi ? 'uefi' : 'bios', compat: m.compat, start: m.start,
    }, `created ${name}${m.start ? ' and started it' : ''}`);
    wantSelect = name;
  }

  function prompt(title: string, label: string, hint: string, submit: (value: string) => string | void, initial = '') {
    open({ kind: 'prompt', title, label, hint, field: field(initial), error: '', submit });
  }

  function submitModal() {
    const m = state.modal;
    if (!m) return;
    if (m.kind === 'prompt') {
      const error = m.submit(m.field.value);
      if (error) { m.error = error; changed(); } else if (state.modal === m) closeModal();
    } else if (m.kind === 'picker') {
      const choice = m.items[m.selected];
      if (!choice) return;
      closeModal();
      m.pick(choice);
    } else if (m.kind === 'create') submitCreate(m);
    else if (m.kind === 'confirm') confirm(m.focus === 0);
    else closeModal();
  }

  function confirm(yes: boolean) {
    const m = state.modal;
    if (!m || m.kind !== 'confirm') return;
    closeModal();
    if (yes) m.run();
  }

  // ---------------------------------------------------------------- actions

  function select(index: number) {
    const vm = state.vms[index];
    if (!vm || vm.name === state.selected) return;
    state.selected = vm.name;
    snapsStale = true;
    changed();
    void loadDetail(true).then(changed, changed);
  }
  function move(delta: number) {
    if (!state.vms.length) return;
    const at = state.vms.findIndex((v) => v.name === state.selected);
    select(Math.max(0, Math.min(state.vms.length - 1, (at < 0 ? 0 : at) + delta)));
  }

  function action(key: string) {
    if (key === 'q') return hooks.quit();
    if (key === '?') return open({ kind: 'help' });
    if (key === 'n') return openCreate();
    const vm = vmNow();
    const why = disabledReason(key, vm);
    if (why) return toast(why, 'info');
    if (!vm) return;
    const name = vm.name;
    switch (key) {
      case 's': return run(`Starting ${name}`, 'start', { name }, `started ${name}`);
      case 'x': return run(`Stopping ${name}`, 'stop', { name }, `stopped ${name}`);
      case 'K': return run(`Killing ${name}`, 'kill', { name }, `killed ${name}`);
      case 'p': return vm.state === 'paused'
        ? run(`Resuming ${name}`, 'resume', { name }, `resumed ${name}`)
        : run(`Pausing ${name}`, 'pause', { name }, `paused ${name}`);
      case 'r': return run(`Resetting ${name}`, 'reset', { name }, `reset ${name}`);
      case 'd': return open({
        kind: 'confirm', title: `Delete ${name}?`, yes: 'Delete', danger: true, focus: 1,
        message: `This deletes ${name} and its ${vm.diskGb}G disk${vm.state !== 'stopped' ? ', and powers it off first' : ''}. It cannot be undone.`,
        run: () => run(`Deleting ${name}`, 'remove', { name, force: true }, `deleted ${name}`),
      });
      case 'e': return run(`Ejecting ISO from ${name}`, 'iso_eject', { name }, `ejected the ISO from ${name}`);
      case 'i': {
        const pick = (c: Choice) => { if (c.value) run(`Attaching ${c.label} to ${name}`, 'iso_attach', { name, iso: c.value }, `attached ${c.label} to ${name}`); };
        const picker: Modal = { kind: 'picker', title: `Attach ISO to ${name}`, hint: 'Enter or click attaches · catalog entries download first', items: isoChoices, selected: 0, hovered: -1, pick };
        open(picker);
        void loadIsos().then((list) => {
          if (state.modal !== picker) return;
          if (!list.length) { closeModal(); toast('No ISOs in the store or catalog. Add one with: hqvm iso add <url>', 'info'); return; }
          picker.items = list; picker.selected = Math.min(picker.selected, list.length - 1); changed();
        });
        return;
      }
      case 'S': return prompt(`Snapshot ${name}`, 'Name ', vm.state === 'stopped' ? 'Disk only (the VM is stopped).' : 'Saves memory too, so it resumes where it was.', (v) => {
        const snapshot = v.trim();
        if (!SNAP_RE.test(snapshot)) return 'Use letters, digits, dot, dash, underscore';
        if (state.detailFor === name && state.snapshots.some((x) => x.name === snapshot)) return `${name} already has a snapshot named "${snapshot}"`;
        run(`Snapshotting ${name}`, 'snapshot_create', { name, snapshot }, `snapshot ${snapshot} created`);
      }, `snap-${new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}`);
      case 'R': {
        void client.call<Snapshot[]>('snapshots', { name }).then((snaps) => {
          if (state.modal) return;
          if (!snaps.length) return toast(`${name} has no snapshots. Press S to create one.`, 'info');
          open({
            kind: 'picker', title: `Restore ${name}`, hint: 'Rolls the VM back. Anything since the snapshot is lost.', selected: snaps.length - 1, hovered: -1,
            items: snaps.map((s) => ({ label: s.name, hint: s.date.slice(0, 16).replace('T', ' '), value: s.name })),
            pick: (c) => { if (c.value) run(`Restoring ${name} to ${c.value}`, 'snapshot_restore', { name, snapshot: c.value }, `${name} restored to ${c.value}`); },
          });
        }, (e) => toast(`Snapshots: ${message(e)}`, 'error'));
        return;
      }
      case 'c': return prompt(`Clone ${name}`, 'New name ', 'Copies the disk and config to a new VM.', (v) => {
        const to = v.trim();
        if (!NAME_RE.test(to)) return 'Use a-z, 0-9, dot, dash, underscore; start with a letter or digit';
        if (state.vms.some((x) => x.name === to)) return `a VM named "${to}" already exists`;
        run(`Cloning ${name} to ${to}`, 'clone', { name, to }, `cloned ${name} to ${to}`);
      }, `${name}-copy`);
      case 't': return typeText(name);
      case 'v': { open({ kind: 'screen', name, image: null, error: '', shots: 0 }); void shoot(); return; }
    }
  }

  function typeText(name: string) {
    prompt(`Type into ${name}`, 'Text ', 'Sent as keystrokes (US layout). Write \\n for Enter.', (v) => {
      if (!v) return 'Nothing to type';
      const text = v.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
      run(`Typing into ${name}`, 'type_text', { name, text }, `typed ${text.length} keys into ${name}`);
    });
  }

  // ---------------------------------------------------------------- keys

  function createKey(m: CreateForm, e: KeyEvent, k: string) {
    const last = 9;
    const go = (delta: number) => { m.focus = (m.focus + delta + last + 1) % (last + 1); };
    const text = [m.name, null, m.cpus, m.memoryMb, m.diskGb][m.focus] ?? null;
    if (k === 'tab') return go(1);
    if (k === 'shift+tab' || (e.name === 'tab' && e.shift)) return go(-1);
    if (k === 'enter') return m.focus === 9 ? closeModal() : submitCreate(m);
    if (m.focus === 1) {
      if (k === 'up') return m.iso > 0 ? void m.iso-- : go(-1);
      if (k === 'down') return m.iso < m.isos.length - 1 ? void m.iso++ : go(1);
      if (k === 'pageup' || k === 'home') return void (m.iso = k === 'home' ? 0 : Math.max(0, m.iso - 5));
      if (k === 'pagedown' || k === 'end') return void (m.iso = k === 'end' ? m.isos.length - 1 : Math.min(m.isos.length - 1, m.iso + 5));
      return;
    }
    if (k === 'up') return go(-1);
    if (k === 'down') return go(1);
    if (text) {
      const next = editText(text, e);
      if (!next) return;
      // The numeric fields take digits only.
      if (m.focus !== 0 && /\D/.test(next.value)) return;
      m.error = '';
      if (m.focus === 0) m.name = next; else if (m.focus === 2) m.cpus = next; else if (m.focus === 3) m.memoryMb = next; else m.diskGb = next;
      return;
    }
    if (k === 'space' || e.name === 'space') {
      if (m.focus === 5) m.uefi = !m.uefi; else if (m.focus === 6) m.compat = !m.compat; else if (m.focus === 7) m.start = !m.start;
      else if (m.focus === 8) submitCreate(m); else if (m.focus === 9) closeModal();
      return;
    }
    if (m.focus >= 8 && (k === 'left' || k === 'right')) m.focus = m.focus === 8 ? 9 : 8;
  }

  function modalKey(e: KeyEvent) {
    const m = state.modal;
    if (!m) return;
    const k = keyOf(e);
    if (k === 'ctrl+c') return hooks.quit();
    if (k === 'escape') return closeModal();
    switch (m.kind) {
      case 'help': closeModal(); break;
      case 'confirm':
        if (k === 'y' || k === 'Y') confirm(true);
        else if (k === 'n' || k === 'N') confirm(false);
        else if (k === 'enter' || e.name === 'space') confirm(m.focus === 0);
        else if (['left', 'right', 'tab', 'shift+tab', 'h', 'l', 'up', 'down'].includes(k)) m.focus = m.focus === 0 ? 1 : 0;
        break;
      case 'prompt':
        if (k === 'enter') submitModal();
        else { const next = editText(m.field, e); if (next) { m.field = next; m.error = ''; } }
        break;
      case 'picker': {
        const n = m.items.length;
        const to = (i: number) => { m.selected = Math.max(0, Math.min(n - 1, i)); };
        if (k === 'enter' || e.name === 'space') submitModal();
        else if (k === 'up' || k === 'k') to(m.selected - 1);
        else if (k === 'down' || k === 'j') to(m.selected + 1);
        else if (k === 'pageup') to(m.selected - 8);
        else if (k === 'pagedown') to(m.selected + 8);
        else if (k === 'home') to(0);
        else if (k === 'end') to(n - 1);
        break;
      }
      case 'create': createKey(m, e, k); break;
      case 'screen':
        if (k === 'r') void shoot();
        else if (k === 't') typeText(m.name);
        else if (k === 'q' || k === 'v' || k === 'enter') closeModal();
        break;
    }
    changed();
  }

  function key(e: KeyEvent) {
    if (state.modal) return modalKey(e);
    const k = keyOf(e);
    if (k === 'ctrl+c') return hooks.quit();
    if (k === 'up' || k === 'k') return move(-1);
    if (k === 'down' || k === 'j') return move(1);
    if (k === 'home' || k === 'g') return select(0);
    if (k === 'end' || k === 'G') return select(state.vms.length - 1);
    if (k === 'pageup') return move(-10);
    if (k === 'pagedown') return move(10);
    if (k === 'ctrl+l') return void refresh();
    action(k);
  }

  function paste(text: string) {
    const m = state.modal;
    if (!m) return;
    if (m.kind === 'prompt') m.field = insertText(m.field, text);
    else if (m.kind === 'create') {
      if (m.focus === 0) m.name = insertText(m.name, text.trim());
      else if (/^\d+$/.test(text.trim())) {
        if (m.focus === 2) m.cpus = insertText(m.cpus, text.trim());
        else if (m.focus === 3) m.memoryMb = insertText(m.memoryMb, text.trim());
        else if (m.focus === 4) m.diskGb = insertText(m.diskGb, text.trim());
      }
    }
    changed();
  }

  const hover = <T>(apply: (value: T) => void) => (value: T) => { hoverClaimed = true; apply(value); };
  const handlers: Handlers = {
    select,
    hoverRow: hover((i: number | null) => { state.hovered = i === null ? -1 : i; }),
    action: (k) => { if (!state.modal) action(k); },
    hoverAction: hover((id: string) => { state.hoverAction = id; }),
    modalKey,
    closeModal,
    confirm,
    submit: submitModal,
    pick: (i) => { const m = state.modal; if (m?.kind === 'picker' && m.items[i]) { m.selected = i; submitModal(); } },
    hoverPick: hover((i: number | null) => { const m = state.modal; if (m?.kind === 'picker') m.hovered = i === null ? -1 : i; }),
    movePick: (d) => { const m = state.modal; if (m?.kind === 'picker') { m.selected = Math.max(0, Math.min(m.items.length - 1, m.selected + d)); changed(); } },
    formFocus: (i) => { const m = state.modal; if (m?.kind === 'create') { m.focus = i; changed(); } },
    formToggle: (f: ToggleField) => { const m = state.modal; if (m?.kind === 'create') { m[f] = !m[f]; m.focus = f === 'uefi' ? 5 : f === 'compat' ? 6 : 7; changed(); } },
    formIso: (i) => { const m = state.modal; if (m?.kind === 'create' && m.isos[i]) { m.iso = i; m.focus = 1; changed(); } },
    formIsoHover: hover((i: number | null) => { const m = state.modal; if (m?.kind === 'create') m.isoHover = i === null ? -1 : i; }),
  };

  function pointerMoved() {
    if (!hoverClaimed) {
      const m = state.modal;
      const had = state.hovered !== -1 || state.hoverAction !== null || (m?.kind === 'picker' && m.hovered !== -1) || (m?.kind === 'create' && m.isoHover !== -1);
      state.hovered = -1;
      state.hoverAction = null;
      if (m?.kind === 'picker') m.hovered = -1;
      if (m?.kind === 'create') m.isoHover = -1;
      if (had) changed();
    }
    hoverClaimed = false;
  }

  return {
    state, handlers, key, paste, pointerMoved, refresh,
    idle: async () => { while (pending.size) await Promise.all([...pending]); },
    start() {
      void refresh();
      timer = setInterval(() => {
        // Snapshots cost a qemu-img run, so they are re-read every fifth tick and after any op.
        if (++ticks % 5 === 0) snapsStale = true;
        void refresh();
        void shoot();
      }, POLL_MS);
    },
    stop() {
      if (timer) clearInterval(timer);
      if (toastTimer) clearTimeout(toastTimer);
      timer = null;
    },
  };
}

export async function runTui(client: Client): Promise<void> {
  // Quit keys and Tab are ours: "q" must be typeable in a text field, and Tab walks our forms.
  const app = await createApp({ quitKeys: [], focusNavigation: false });
  const c = createController(client, { invalidate: () => app.invalidate(), quit: () => app.quit() });
  app.render(({ ui }) => view(ui, c.state, c.handlers));
  app.on('key', (e) => c.key(e));
  app.on('paste', (e) => c.paste(e.text));
  app.on('mouse', (e) => { if (e.action === 'move') c.pointerMoved(); });
  c.start();
  try {
    await app.start();
  } finally {
    c.stop();
  }
  const left = c.state.jobs.map((j) => j.label);
  if (left.length) {
    console.error(`hqvm: still finishing: ${left.join(', ')} (Ctrl+C to abandon)`);
    await c.idle();
  }
}
