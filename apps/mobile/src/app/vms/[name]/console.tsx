import React from 'react';
import { Text, View } from 'react-native';
import { Redirect, Stack, useLocalSearchParams } from 'expo-router';
import { consoleUrl, isLocalHost, isPlainHttp } from '../../../api';
import { useServers } from '../../../servers';
import { ConsoleView } from '../../../ConsoleView';
import { c } from '../../../theme';

export default function Console() {
  const { name } = useLocalSearchParams<{ name: string }>();
  const { active, loaded } = useServers();
  if (loaded && !active) return <Redirect href="/" />;
  if (!active || !name) return null;
  const plain = isPlainHttp(active.url);
  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <Stack.Screen options={{ title: `${name} console` }} />
      {plain && (
        <Text style={{ color: c.dim, backgroundColor: c.card, fontSize: 11, paddingHorizontal: 12, paddingVertical: 6 }}>
          {isLocalHost(active.url)
            ? 'Plain http server: the console loads only because this app allows cleartext traffic (Android usesCleartextTraffic, iOS local networking). Rotate the phone for landscape.'
            : 'Plain http to a host outside your LAN: keystrokes and the key are unencrypted, and iOS will refuse to load it. Put the server behind HTTPS.'}
        </Text>
      )}
      <ConsoleView uri={consoleUrl(active, name)} origin={active.url} />
    </View>
  );
}
