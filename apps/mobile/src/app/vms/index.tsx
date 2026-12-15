import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { Redirect, router } from 'expo-router';
import { errorMessage, fmtMem, isLocalHost, isPlainHttp, type HostInfo, type Stats, type VmInfo } from '../../api';
import { useServers } from '../../servers';
import { Badge, Banner, Btn, Card, P, Screen, useConfirm, usePoll } from '../../ui';
import { c } from '../../theme';

export default function VmList() {
  const { api, active, loaded } = useServers();
  const confirm = useConfirm();
  const [vms, setVms] = useState<VmInfo[] | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [host, setHost] = useState<HostInfo | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [actErr, setActErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!api) return;
    try {
      const [v, st] = await Promise.all([api.vms(), api.stats()]);
      setVms(v);
      setStats(st);
      setHost(st.host);
      setErr(null);
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, [api]);
  usePoll(load, 3000, !!api);

  if (loaded && !api) return <Redirect href="/" />;
  if (!api || !active) return null;

  const act = async (vm: VmInfo, what: 'start' | 'stop') => {
    if (what === 'stop' && !(await confirm({ title: `Stop ${vm.name}?`, message: 'Asks the guest to shut down (ACPI). It is powered off hard if it does not.', confirmLabel: 'Stop', destructive: true }))) return;
    setBusy(vm.name);
    setActErr(null);
    try { await api[what](vm.name); } catch (e) { setActErr(`${what} ${vm.name}: ${errorMessage(e)}`); }
    await load();
    setBusy(null);
  };

  return (
    <Screen refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: c.text, fontSize: 18, fontWeight: '700' }}>{active.name}</Text>
          <Text style={{ color: c.dim, fontSize: 12 }}>
            {host ? `${host.running}/${host.vms} running · ${host.kvm ? 'KVM' : 'no KVM (slow)'} · ${host.cpus} CPUs · ${fmtMem(host.freeMemoryMb)} free of ${fmtMem(host.memoryMb)}` : active.url}
          </Text>
        </View>
        <Btn label="Servers" small onPress={() => router.navigate('/')} />
      </View>
      {isPlainHttp(active.url) && !isLocalHost(active.url) && <Banner kind="warn">Plain http outside your LAN: put this server behind HTTPS.</Banner>}
      {err && <Banner>{err}</Banner>}
      {actErr && <Banner onDismiss={() => setActErr(null)}>{actErr}</Banner>}
      {vms === null && !err && <ActivityIndicator color={c.accent} style={{ marginTop: 24 }} />}
      {vms?.length === 0 && <Card><P>No VMs on this server yet.</P></Card>}
      {vms?.map((vm) => {
        const h = stats?.history[vm.name];
        const last = h?.[h.length - 1];
        return (
          <Card key={vm.name}>
            <Pressable accessibilityRole="button" accessibilityLabel={`Open ${vm.name}`} onPress={() => router.push(`/vms/${encodeURIComponent(vm.name)}`)} style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ color: c.text, fontSize: 17, fontWeight: '700', flex: 1 }}>{vm.name}</Text>
                <Badge state={vm.state} />
              </View>
              <Text style={{ color: c.dim, fontSize: 13, fontVariant: ['tabular-nums'] }}>
                {vm.cpus} CPU · {fmtMem(vm.memoryMb)} · {vm.diskGb} GB disk
                {vm.state !== 'stopped' && last ? ` · CPU ${last.cpuPct.toFixed(1)}% · ${fmtMem(last.rssMb)} used` : ''}
              </Text>
            </Pressable>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {vm.state === 'stopped'
                ? <Btn label="Start" variant="primary" small busy={busy === vm.name} onPress={() => act(vm, 'start')} />
                : <Btn label="Stop" variant="danger" small busy={busy === vm.name} onPress={() => act(vm, 'stop')} />}
              {vm.state !== 'stopped' && <Btn label="Console" small onPress={() => router.push(`/vms/${encodeURIComponent(vm.name)}/console`)} />}
              <Btn label="Details" small onPress={() => router.push(`/vms/${encodeURIComponent(vm.name)}`)} />
            </View>
          </Card>
        );
      })}
      <Btn label="Create VM" variant="primary" onPress={() => router.push('/vms/new')} />
    </Screen>
  );
}
