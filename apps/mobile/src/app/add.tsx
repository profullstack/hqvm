import React, { useState } from 'react';
import { Platform, View } from 'react-native';
import { router } from 'expo-router';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { createApi, errorMessage, isLocalHost, isPlainHttp, normalizeUrl, parseConnectionLink } from '../api';
import { useServers } from '../servers';
import { Banner, Btn, Card, Field, H, P, Screen } from '../ui';

export default function AddServer() {
  const { add } = useServers();
  const [link, setLink] = useState('');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [perm, requestPerm] = useCameraPermissions();

  /** Returns true when the text was a connection link and the fields were filled from it. */
  const applyLink = (text: string): boolean => {
    const p = parseConnectionLink(text);
    if (!p) return false;
    setUrl(p.url);
    setKey(p.key);
    setErr(null);
    setNote('Filled the URL and key from the link.');
    return true;
  };
  const onLink = (text: string) => {
    setLink(text);
    if (!text.trim()) return;
    if (!applyLink(text)) { setNote(null); setErr('That link has no "#key=..." part. Paste the full link the server printed, or fill the fields below.'); }
  };

  const startScan = async () => {
    setErr(null);
    const p = perm?.granted ? perm : await requestPerm();
    if (!p.granted) { setErr('Camera permission was refused, so the QR code cannot be scanned. Paste the link instead, or allow the camera in system settings.'); return; }
    setScanning(true);
  };

  const save = async () => {
    setErr(null);
    setNote(null);
    setBusy(true);
    try {
      const u = normalizeUrl(url);
      const k = key.trim();
      if (!k) throw new Error('enter the server key');
      const { host } = await createApi({ url: u, key: k }).validate();
      await add({ name: name.trim() || host.hostname || u.replace(/^https?:\/\//, ''), url: u, key: k });
      router.replace('/vms');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  let cleanUrl = '';
  try { cleanUrl = url.trim() ? normalizeUrl(url) : ''; } catch { /* shown on save */ }

  return (
    <Screen>
      <Card>
        <H>Connection link</H>
        <Field label="Paste connection link" placeholder="http://192.168.1.5:7780/#key=hqvm_..." value={link} onChangeText={onLink} keyboardType="url" secureTextEntry />
        {Platform.OS !== 'web' && !scanning && <Btn label="Scan QR code" onPress={startScan} />}
        {scanning && (
          <View style={{ gap: 8 }}>
            <View style={{ height: 260, borderRadius: 8, overflow: 'hidden' }}>
              <CameraView
                style={{ flex: 1 }}
                facing="back"
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                onBarcodeScanned={({ data }) => {
                  if (applyLink(data)) setScanning(false);
                  else setErr('That QR code is not an hqvm connection link.');
                }}
              />
            </View>
            <Btn label="Stop scanning" onPress={() => setScanning(false)} />
          </View>
        )}
      </Card>
      <Card>
        <H>Or fill in by hand</H>
        <Field label="Name (optional)" placeholder="the host name is used if empty" value={name} onChangeText={setName} autoCapitalize="words" />
        <Field label="Server URL" placeholder="http://192.168.1.5:7780" value={url} onChangeText={setUrl} keyboardType="url" />
        <Field label="Key" placeholder="hqvm_..." value={key} onChangeText={setKey} secureTextEntry hint="Printed by hqvm serve; also in ~/.config/hqvm/key on the server." />
      </Card>
      {cleanUrl !== '' && isPlainHttp(cleanUrl) && (isLocalHost(cleanUrl)
        ? <Banner kind="info">Plain http: fine on a LAN you trust. Anyone on that network can read the key off the wire.</Banner>
        : <Banner kind="warn">This is plain http to a host outside your LAN, so the key and everything you type into a VM cross the internet unencrypted. Put the server behind HTTPS (a reverse proxy with a certificate) and use the https:// address. iOS will also refuse plain http to a non-local host.</Banner>)}
      {note && !err && <Banner kind="ok">{note}</Banner>}
      {err && <Banner>{err}</Banner>}
      <Btn label="Test and save" variant="primary" busy={busy} onPress={save} />
      <P dim style={{ fontSize: 12 }}>Saving checks /api/health and then /api/v1/host with the key, so a wrong URL or key is caught here.</P>
    </Screen>
  );
}
