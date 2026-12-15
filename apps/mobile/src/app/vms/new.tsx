import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { errorMessage, fmtBytes, type CatalogEntry, type CreateOpts, type IsoInfo } from '../../api';
import { useServers } from '../../servers';
import { Banner, Btn, Card, Choice, Field, H, P, Screen, Segmented, Toggle } from '../../ui';

type IsoMode = 'none' | 'store' | 'catalog' | 'url';

const int = (label: string, s: string, min: number): number => {
  const n = Number(s.trim());
  if (!Number.isInteger(n) || n < min) throw new Error(`${label} must be a whole number of at least ${min}`);
  return n;
};

export default function NewVm() {
  const { api, loaded } = useServers();
  const [name, setName] = useState('');
  const [cpus, setCpus] = useState('2');
  const [mem, setMem] = useState('2048');
  const [disk, setDisk] = useState('20');
  const [mode, setMode] = useState<IsoMode>('none');
  const [storeIso, setStoreIso] = useState('');
  const [catIso, setCatIso] = useState('');
  const [isoUrl, setIsoUrl] = useState('');
  const [uefi, setUefi] = useState(false);
  const [compat, setCompat] = useState(false);
  const [start, setStart] = useState(true);
  const [isos, setIsos] = useState<IsoInfo[] | null>(null);
  const [catalog, setCatalog] = useState<CatalogEntry[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [listErr, setListErr] = useState<string | null>(null);

  useEffect(() => {
    if (!api) return;
    Promise.all([api.isos(), api.isoCatalog()]).then(([i, cat]) => { setIsos(i); setCatalog(cat); }).catch((e) => setListErr('Could not load the ISO lists: ' + errorMessage(e)));
  }, [api]);

  if (loaded && !api) return <Redirect href="/" />;
  if (!api) return null;

  const submit = async () => {
    setErr(null);
    setBusy(true);
    try {
      const n = name.trim();
      if (!n) throw new Error('give the VM a name');
      const o: CreateOpts = { name: n, cpus: int('CPUs', cpus, 1), memoryMb: int('Memory', mem, 128), diskGb: int('Disk', disk, 1), firmware: uefi ? 'uefi' : 'bios', compat, start };
      if (mode === 'store') { if (!storeIso) throw new Error('pick an ISO from the store'); o.iso = storeIso; }
      if (mode === 'catalog') { if (!catIso) throw new Error('pick an ISO from the catalog'); o.iso = catIso; }
      if (mode === 'url') { if (!/^https?:\/\/\S+$/i.test(isoUrl.trim())) throw new Error('the ISO URL must start with http:// or https://'); o.iso = isoUrl.trim(); }
      const vm = await api.create(o);
      router.replace(`/vms/${encodeURIComponent(vm.name)}`);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Card>
        <Field label="Name" placeholder="my-vm" value={name} onChangeText={setName} />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}><Field label="CPUs" value={cpus} onChangeText={setCpus} keyboardType="number-pad" /></View>
          <View style={{ flex: 1 }}><Field label="Memory (MB)" value={mem} onChangeText={setMem} keyboardType="number-pad" /></View>
          <View style={{ flex: 1 }}><Field label="Disk (GB)" value={disk} onChangeText={setDisk} keyboardType="number-pad" /></View>
        </View>
      </Card>
      <Card>
        <H>ISO</H>
        <Segmented value={mode} onChange={setMode} options={[{ value: 'none', label: 'None' }, { value: 'store', label: 'Store' }, { value: 'catalog', label: 'Catalog' }, { value: 'url', label: 'URL' }]} />
        {listErr && mode !== 'none' && mode !== 'url' && <Banner>{listErr}</Banner>}
        {mode === 'none' && <P dim>An empty disk and no CD. Attach an ISO later from the VM screen.</P>}
        {mode === 'store' && (isos?.length === 0 ? <P dim>The server's ISO store is empty. Use the catalog or a URL.</P> : isos?.map((i) => (
          <Choice key={i.name} label={i.name} sub={i.status === 'ready' ? fmtBytes(i.bytes) : `downloading ${i.progress ?? 0}%`} selected={storeIso === i.name} onPress={() => setStoreIso(i.name)} />
        )))}
        {mode === 'catalog' && catalog?.map((e) => <Choice key={e.id} label={e.title} sub={e.id} selected={catIso === e.id} onPress={() => setCatIso(e.id)} />)}
        {mode === 'url' && <Field label="ISO URL" placeholder="https://example.org/installer.iso" value={isoUrl} onChangeText={setIsoUrl} keyboardType="url" />}
        {(mode === 'catalog' || mode === 'url') && <P dim style={{ fontSize: 12 }}>The server downloads the ISO before it answers, so creating can take minutes. Keep this screen open.</P>}
      </Card>
      <Card>
        <Toggle label="UEFI firmware" hint="Off = legacy BIOS" value={uefi} onValueChange={setUefi} />
        <Toggle label="Compatibility hardware" hint="SATA, e1000 and std VGA for guests without virtio drivers (Windows installers)" value={compat} onValueChange={setCompat} />
        <Toggle label="Start now" value={start} onValueChange={setStart} />
      </Card>
      {err && <Banner>{err}</Banner>}
      <Btn label={busy ? 'Creating' : 'Create VM'} variant="primary" busy={busy} onPress={submit} />
    </Screen>
  );
}
