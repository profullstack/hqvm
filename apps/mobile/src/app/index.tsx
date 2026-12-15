import React, { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { errorMessage, isLocalHost, isPlainHttp } from '../api';
import { useServers } from '../servers';
import { secureKind } from '../secure';
import { Banner, Btn, Card, P, Screen, useConfirm } from '../ui';
import { c } from '../theme';

export default function Servers() {
  const { loaded, loadError, servers, active, setActive, remove } = useServers();
  const confirm = useConfirm();
  const [err, setErr] = useState<string | null>(null);

  if (!loaded) return <View style={{ flex: 1, backgroundColor: c.bg, justifyContent: 'center' }}><ActivityIndicator color={c.accent} /></View>;

  const open = async (id: string) => {
    try { await setActive(id); router.push('/vms'); } catch (e) { setErr(errorMessage(e)); }
  };
  const del = async (id: string, name: string) => {
    if (!(await confirm({ title: `Remove ${name}?`, message: 'This forgets the server and its key on this phone. The server and its VMs are not touched.', confirmLabel: 'Remove', destructive: true }))) return;
    try { await remove(id); } catch (e) { setErr(errorMessage(e)); }
  };

  return (
    <Screen>
      {loadError && <Banner>{loadError}</Banner>}
      {err && <Banner onDismiss={() => setErr(null)}>{err}</Banner>}
      {servers.length === 0 && (
        <Card>
          <P>No servers yet.</P>
          <P dim>On the machine that runs your VMs, start the server with "hqvm serve -H 0.0.0.0". It prints a connection link: paste or scan it here.</P>
        </Card>
      )}
      {servers.map((s) => (
        <Card key={s.id} style={s.id === active?.id ? { borderColor: c.accent } : undefined}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Open ${s.name}`} onPress={() => open(s.id)} style={{ gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ color: c.text, fontSize: 17, fontWeight: '700', flex: 1 }}>{s.name}</Text>
              {s.id === active?.id && <Text style={{ color: c.accent, fontSize: 12, fontWeight: '600' }}>active</Text>}
            </View>
            <Text style={{ color: c.dim, fontSize: 13 }}>{s.url}</Text>
          </Pressable>
          {isPlainHttp(s.url) && !isLocalHost(s.url) && <Banner kind="warn">Plain http to a host outside your LAN: the key travels unencrypted. Put this server behind HTTPS.</Banner>}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}><Btn label="Open" variant="primary" onPress={() => open(s.id)} /></View>
            <Btn label="Remove" variant="danger" onPress={() => del(s.id, s.name)} />
          </View>
        </Card>
      ))}
      <Btn label="Add server" variant={servers.length ? 'default' : 'primary'} onPress={() => router.push('/add')} />
      <P dim style={{ fontSize: 12 }}>
        A server key is God Mode: anyone holding it can start, stop and delete every VM on that machine. Keys are kept in the {secureKind}. Plain http is fine on a LAN you trust; a server reachable beyond the LAN should sit behind HTTPS.
      </P>
    </Screen>
  );
}
