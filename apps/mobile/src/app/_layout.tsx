import React from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ServersProvider } from '../servers';
import { DialogProvider } from '../ui';
import { c } from '../theme';

export default function RootLayout() {
  return (
    <ServersProvider>
      <DialogProvider>
        <StatusBar style="light" />
        <Stack screenOptions={{ headerStyle: { backgroundColor: c.card }, headerTintColor: c.text, headerTitleStyle: { color: c.text }, contentStyle: { backgroundColor: c.bg } }}>
          <Stack.Screen name="index" options={{ title: 'hqvm servers' }} />
          <Stack.Screen name="add" options={{ title: 'Add server' }} />
          <Stack.Screen name="vms/index" options={{ title: 'VMs' }} />
          <Stack.Screen name="vms/new" options={{ title: 'Create VM' }} />
          <Stack.Screen name="vms/[name]/index" options={{ title: 'VM' }} />
          <Stack.Screen name="vms/[name]/console" options={{ title: 'Console' }} />
        </Stack>
      </DialogProvider>
    </ServersProvider>
  );
}
