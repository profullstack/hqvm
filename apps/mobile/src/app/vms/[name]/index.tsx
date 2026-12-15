import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, Text, View } from 'react-native';
import { Redirect, Stack, router, useLocalSearchParams } from 'expo-router';
import { ApiError, baseName, errorMessage, fmtBytes, fmtMem, type CatalogEntry, type IsoInfo, type Snapshot, type StatPoint, type VmInfo } from '../../../api';
import { useServers } from '../../../servers';
import { Sparkline } from '../../../Sparkline';
import { Badge, Banner, Btn, Card, Choice, Field, H, KV, P, Row, Screen, useConfirm, usePoll } from '../../../ui';
import { c } from '../../../theme';

const KEYS: { label: string; keys: string[] }[] = [
  { label: 'Enter', keys: ['ret'] },
  { label: 'Esc', keys: ['esc'] },
  { label: 'Tab', keys: ['tab'] },
  { label: 'Ctrl+Alt+Del', keys: ['ctrl-alt-delete'] },
];
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'never');

export default function VmDetail() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const { api, active, loaded } = useServers();
  const confirm = useConfirm();
  const [vm, setVm] = useState<VmInfo | null>(null);
  const [history, setHistory] = useState<StatPoint[]>([]);
  const [snaps, setSnaps] = useState<Snapshot[] | null>(null);
  const [isos, setIsos] = useState<IsoInfo[] | null>(null);
  const [catalog, setCatalog] = useState<CatalogEntry[] | null>(null);
  const [shot, setShot] = useState<string | null>(null);
  const [shotErr, setShotErr] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [text, setText] = useState('');
  const [snapName, setSnapName] = useState('');
  const [showIsos, setShowIsos] = useState(false);

  const load = useCallback(async () => {
    if (!api || !name || gone) return;
    try {
      const [v, st] = await Promise.all([api.vm(name), api.stats()]);
      setVm(v);
      setHistory(st.history[name] ?? []);
      setLoadErr(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setGone(true);
      setLoadErr(errorMessage(e));
    }
  }, [api, name, gone]);
  usePoll(load, 3000, !!api && !gone);

  const loadSnaps = useCallback(async () => {
    if (!api || !name) return;
    try { setSnaps(await api.snapshots(name)); } catch (e) { setErr('snapshots: ' + errorMessage(e)); }
  }, [api, name]);
  useEffect(() => { loadSnaps(); }, [loadSnaps]);

  const live = vm?.state === 'running' || vm?.state === 'paused';
  const loadShot = useCallback(async () => {
    if (!api || !name) return;
    try { setShot(await api.screenshotDataUri(name)); setShotErr(null); } catch (e) { setShotErr(errorMessage(e)); }
  }, [api, name]);
  // Running: a new frame every 2 s. Paused: the screen cannot change, so one frame is enough.
  usePoll(loadShot, vm?.state === 'paused' ? 3_600_000 : 2000, !!live && !gone);
  useEffect(() => { if (!live) { setShot(null); setShotErr(null); } }, [live]);

  if (loaded && !api) return <Redirect href="/" />;
  if (!api || !active || !name) return null;

  /** Every action goes through here: one busy flag, the error shown, the VM re-read. */
  const run = async (id: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(id);
    setErr(null);
    setNote(null);
    try { await fn(); if (done) setNote(done); } catch (e) { setErr(`${id}: ${errorMessage(e)}`); }
    await load();
    setBusy(null);
  };
  const sure = (title: string, message: string, confirmLabel: string) => confirm({ title, message, confirmLabel, destructive: true });

  const openIsos = async () => {
    setShowIsos(true);
    try { const [i, cat] = await Promise.all([api.isos(), api.isoCatalog()]); setIsos(i); setCatalog(cat); } catch (e) { setErr('ISO lists: ' + errorMessage(e)); }
  };
  const attach = (src: string, label: string) => run('attach ISO', async () => { await api.isoAttach(name, src); setShowIsos(false); }, `Attached ${label}.`);
  const del = async () => {
    if (!(await confirm({ title: `Delete ${name}?`, message: `This deletes the VM and its disk${vm && vm.state !== 'stopped' ? ' (it is powered off first)' : ''}. It cannot be undone.`, confirmLabel: 'Delete', destructive: true, typed: name }))) return;
    setBusy('delete');
    setErr(null);
    try { await api.remove(name, true); setGone(true); router.replace('/vms'); } catch (e) { setErr('delete: ' + errorMessage(e)); setBusy(null); }
  };

  const title = <Stack.Screen options={{ title: name }} />;
  if (!vm) {
    return (
      <Screen>
        {title}
        {loadErr ? <Banner>{loadErr}</Banner> : <ActivityIndicator color={c.accent} style={{ marginTop: 24 }} />}
        {gone && <Btn label="Back to VMs" onPress={() => router.replace('/vms')} />}
      </Screen>
    );
  }
  const stopped = vm.state === 'stopped';
  const any = busy !== null;

  return (
    <Screen refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await Promise.all([load(), loadSnaps()]); setRefreshing(false); }}>
      {title}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={{ color: c.text, fontSize: 20, fontWeight: '700', flex: 1 }}>{vm.name}</Text>
        <Badge state={vm.state} />
      </View>
      {loadErr && <Banner>{loadErr}</Banner>}
      {err && <Banner onDismiss={() => setErr(null)}>{err}</Banner>}
      {note && <Banner kind="ok" onDismiss={() => setNote(null)}>{note}</Banner>}

      {live && (
        <Card style={{ padding: 0, overflow: 'hidden', gap: 0 }}>
          <Pressable accessibilityRole="button" accessibilityLabel="Open console" onPress={() => router.push(`/vms/${encodeURIComponent(name)}/console`)}>
            <View style={{ aspectRatio: 16 / 10, backgroundColor: '#000', justifyContent: 'center' }}>
              {shot
                ? <Image testID="screenshot" source={{ uri: shot }} resizeMode="contain" fadeDuration={0} style={{ width: '100%', height: '100%' }} accessibilityLabel={`Screen of ${name}`} />
                : !shotErr && <ActivityIndicator color={c.accent} />}
            </View>
          </Pressable>
          {shotErr
            ? <Text accessibilityRole="alert" style={{ color: c.danger, fontSize: 12, padding: 8 }}>Screenshot failed: {shotErr}</Text>
            : <Text style={{ color: c.dim, fontSize: 11, padding: 8 }}>{vm.state === 'paused' ? 'Paused: the screen is frozen.' : 'Refreshes every 2 s.'} Tap for the live console.</Text>}
        </Card>
      )}

      <Card>
        <H>Power</H>
        <Row>
          {stopped && <Btn label="Start" variant="primary" busy={busy === 'start'} disabled={any} onPress={() => run('start', () => api.start(name))} />}
          {live && <Btn label="Console" variant="primary" onPress={() => router.push(`/vms/${encodeURIComponent(name)}/console`)} />}
          {vm.state === 'running' && <Btn label="Pause" busy={busy === 'pause'} disabled={any} onPress={() => run('pause', () => api.pause(name))} />}
          {vm.state === 'paused' && <Btn label="Resume" busy={busy === 'resume'} disabled={any} onPress={() => run('resume', () => api.resume(name))} />}
          {live && <Btn label="Stop" variant="danger" busy={busy === 'stop'} disabled={any} onPress={async () => { if (await sure(`Stop ${name}?`, 'Asks the guest to shut down (ACPI). It is powered off hard if it does not.', 'Stop')) run('stop', () => api.stop(name)); }} />}
          {live && <Btn label="Reset" variant="danger" busy={busy === 'reset'} disabled={any} onPress={async () => { if (await sure(`Reset ${name}?`, 'Like pressing the reset button: unsaved work in the guest is lost.', 'Reset')) run('reset', () => api.reset(name)); }} />}
          {live && <Btn label="Kill" variant="danger" busy={busy === 'kill'} disabled={any} onPress={async () => { if (await sure(`Kill ${name}?`, 'Cuts the power now. Unsaved work in the guest is lost and its disk may need a check.', 'Kill')) run('kill', () => api.kill(name)); }} />}
        </Row>
      </Card>

      <Card>
        <H>Usage</H>
        {history.length === 0
          ? <P dim>{stopped ? 'Not running: no samples.' : 'Waiting for the first samples.'}</P>
          : (
            <Row style={{ alignItems: 'flex-start', gap: 16 }}>
              <Sparkline label="CPU" values={history.map((p) => p.cpuPct)} color={c.accent} format={(n) => `${n.toFixed(1)}%`} />
              <Sparkline label="Memory" values={history.map((p) => p.rssMb)} color={c.blue} format={(n) => fmtMem(Math.round(n))} max={vm.memoryMb} />
            </Row>
          )}
        {history.length > 0 && <P dim style={{ fontSize: 11 }}>CPU is percent of one host core ({vm.cpus} vCPUs can reach {vm.cpus * 100}%). Last {Math.round((history[history.length - 1].ts - history[0].ts) / 1000)} s.</P>}
      </Card>

      {live && (
        <Card>
          <H>Keyboard</H>
          <Field label="Type text" placeholder="typed into the VM as keystrokes (US layout)" value={text} onChangeText={setText} multiline />
          <Row>
            <Btn label="Type" busy={busy === 'type text'} disabled={any || !text} onPress={() => run('type text', async () => { const r = await api.typeText(name, text); setText(''); setNote(`Typed ${r.typed} characters.`); })} />
            <Btn label="Type + Enter" disabled={any || !text} onPress={() => run('type text', async () => { const r = await api.typeText(name, text + '\n'); setText(''); setNote(`Typed ${r.typed} characters.`); })} />
          </Row>
          <Row>
            {KEYS.map((k) => (
              <Btn
                key={k.label}
                label={k.label}
                small
                disabled={any}
                onPress={async () => {
                  if (k.label === 'Ctrl+Alt+Del' && !(await sure('Send Ctrl+Alt+Del?', 'Most guests reboot on this.', 'Send'))) return;
                  run('send keys', () => api.sendKeys(name, k.keys), `Sent ${k.label}.`);
                }}
              />
            ))}
          </Row>
        </Card>
      )}

      <Card>
        <H>Config</H>
        <View>
          <KV k="CPUs" v={vm.cpus} />
          <KV k="Memory" v={fmtMem(vm.memoryMb)} />
          <KV k="Disk" v={`${vm.diskGb} GB (${fmtBytes(vm.diskBytes)} used on the host)`} />
          <KV k="Firmware" v={vm.firmware.toUpperCase()} />
          <KV k="Boot order" v={vm.boot} />
          <KV k="Acceleration" v={vm.accel === 'kvm' ? 'KVM' : 'TCG (software, slow)'} />
          <KV k="Hardware" v={vm.compat ? 'compat (SATA, e1000, std VGA)' : 'virtio'} />
          <KV k="Started" v={when(vm.startedAt)} />
          <KV k="Created" v={when(vm.createdAt)} />
          {vm.pid ? <KV k="PID" v={vm.pid} /> : null}
          {vm.notes ? <KV k="Notes" v={vm.notes} /> : null}
        </View>
      </Card>

      <Card>
        <H>Port forwards</H>
        {vm.forwards.length === 0 ? <P dim>None.</P> : (
          <View>
            {vm.forwards.map((f, i) => <KV key={i} k={(f.proto || 'tcp').toUpperCase()} v={`host 127.0.0.1:${f.host} -> guest :${f.guest}`} />)}
            <P dim style={{ fontSize: 11, marginTop: 4 }}>Forwards listen on the server's own loopback, so use them from that machine (or through an SSH tunnel to it), not from this phone.</P>
          </View>
        )}
      </Card>

      <Card>
        <H>CD / ISO</H>
        <P>{vm.iso ? baseName(vm.iso) : 'No ISO attached.'}</P>
        <Row>
          <Btn label={vm.iso ? 'Change ISO' : 'Attach ISO'} disabled={any} onPress={() => (showIsos ? setShowIsos(false) : openIsos())} />
          {vm.iso && <Btn label="Eject" busy={busy === 'eject'} disabled={any} onPress={() => run('eject', () => api.isoEject(name), 'Ejected.')} />}
        </Row>
        {showIsos && (
          <View style={{ gap: 6 }}>
            {busy === 'attach ISO' && <Row><ActivityIndicator color={c.accent} /><P dim>Attaching. A catalog ISO is downloaded first, which can take minutes.</P></Row>}
            {!isos && !catalog && <ActivityIndicator color={c.accent} />}
            {isos && <P dim style={{ fontSize: 12 }}>In the server's store</P>}
            {isos?.length === 0 && <P dim>Empty.</P>}
            {isos?.filter((i) => i.status === 'ready').map((i) => <Choice key={i.name} label={i.name} sub={fmtBytes(i.bytes)} selected={baseName(vm.iso) === i.name} onPress={() => !any && attach(i.name, i.name)} />)}
            {catalog && <P dim style={{ fontSize: 12 }}>Catalog (downloaded by the server on first use)</P>}
            {catalog?.map((e) => <Choice key={e.id} label={e.title} sub={e.id} selected={false} onPress={() => !any && attach(e.id, e.title)} />)}
          </View>
        )}
      </Card>

      <Card>
        <H>Snapshots</H>
        {snaps === null ? <ActivityIndicator color={c.accent} /> : snaps.length === 0 ? <P dim>None yet.</P> : snaps.map((sn) => (
          <View key={sn.name} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: c.text, fontSize: 14, fontWeight: '600' }}>{sn.name}</Text>
              <Text style={{ color: c.dim, fontSize: 11 }}>{sn.date}{sn.vmStateBytes ? ` · ${fmtBytes(sn.vmStateBytes)} memory` : ''}</Text>
            </View>
            <Btn label="Restore" small disabled={any} onPress={async () => { if (await sure(`Restore "${sn.name}"?`, `Rolls ${name} back to this snapshot. Everything since then is lost.`, 'Restore')) run('restore snapshot', () => api.snapshotRestore(name, sn.name), `Restored ${sn.name}.`); }} />
            <Btn label="Delete" small variant="danger" disabled={any} onPress={async () => { if (await sure(`Delete snapshot "${sn.name}"?`, 'The VM itself is not changed.', 'Delete')) run('delete snapshot', async () => { await api.snapshotDelete(name, sn.name); await loadSnaps(); }, `Deleted ${sn.name}.`); }} />
          </View>
        ))}
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
          <View style={{ flex: 1 }}><Field label="New snapshot name" placeholder="before-upgrade" value={snapName} onChangeText={setSnapName} /></View>
          <Btn label="Create" busy={busy === 'create snapshot'} disabled={any || !snapName.trim()} onPress={() => run('create snapshot', async () => { await api.snapshotCreate(name, snapName.trim()); setSnapName(''); await loadSnaps(); }, 'Snapshot created.')} />
        </View>
      </Card>

      <Card style={{ borderColor: c.danger }}>
        <H>Danger</H>
        <Btn label="Delete VM" variant="danger" busy={busy === 'delete'} disabled={any} onPress={del} />
      </Card>
    </Screen>
  );
}
