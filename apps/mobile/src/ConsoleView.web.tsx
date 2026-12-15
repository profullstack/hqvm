import React from 'react';

/** Web preview: the console is just the server's page in an iframe. */
export function ConsoleView({ uri }: { uri: string; origin: string }) {
  return <iframe src={uri} title="console" style={{ flex: 1, border: 0, width: '100%', height: '100%', background: '#000' }} />;
}
