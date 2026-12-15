import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { c } from './theme';

/** The server's own web console (noVNC) in a WebView. Load failures are shown, never swallowed. */
export function ConsoleView({ uri, origin }: { uri: string; origin: string }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      {err && <Text style={{ color: c.danger, padding: 12, backgroundColor: c.card }}>{err}</Text>}
      <WebView
        source={{ uri }}
        style={{ flex: 1, backgroundColor: '#000' }}
        originWhitelist={['http://*', 'https://*']}
        javaScriptEnabled
        domStorageEnabled
        mixedContentMode="always"
        allowsInlineMediaPlayback
        setSupportMultipleWindows={false}
        keyboardDisplayRequiresUserAction={false}
        onLoadStart={() => setErr(null)}
        onError={(e) => setErr(`Could not load the console from ${origin}: ${e.nativeEvent.description || 'load failed'}`)}
        onHttpError={(e) => setErr(`The server answered HTTP ${e.nativeEvent.statusCode} for the console page.`)}
      />
    </View>
  );
}
