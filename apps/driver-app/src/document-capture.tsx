import { useState } from 'react';
import { Image, Platform, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { Button, FieldLabel, colors } from '@transpo/ui';
import type { DriverDocument, LocalFile } from '@transpo/client';
import { useDriver } from '@/src/driver-context';

export interface Captured { storage_key: string; preview?: string; is_pdf: boolean }

/**
 * One document slot of the onboarding form: take a photo (or pick a file/PDF), upload it straight
 * to private storage through a signed URL, and show its review status from the admin queue.
 */
export function DocumentCapture({
  fieldKey, label, value, status, error, onUploaded,
}: {
  fieldKey: string;
  label: string;
  value?: Captured;
  status?: DriverDocument;
  error?: string;
  onUploaded: (c: Captured) => void;
}) {
  const { s, api } = useDriver();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();

  async function send(file: LocalFile) {
    setBusy(true); setFailed(undefined);
    try {
      const { storage_key } = await api.uploadDocument(fieldKey, file);
      onUploaded({ storage_key, preview: file.uri, is_pdf: file.content_type === 'application/pdf' });
    } catch (e) {
      setFailed((e as { code?: string }).code === 'file_too_large' ? s.errors.file_too_large : s.uploadFailed);
    } finally {
      setBusy(false);
    }
  }

  async function takePhoto() {
    if (Platform.OS !== 'web') {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) { setFailed(s.cameraDenied); return; }
    }
    // quality < 1 makes iOS hand back a compressed JPEG instead of a large HEIC.
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.7, exif: false });
    const a = r.canceled ? undefined : r.assets[0];
    if (a) await send({ uri: a.uri, content_type: a.mimeType ?? 'image/jpeg' });
  }

  async function chooseFile() {
    const r = await DocumentPicker.getDocumentAsync({ type: ['image/jpeg', 'image/png', 'image/heic', 'image/webp', 'application/pdf'], copyToCacheDirectory: true });
    const a = r.canceled ? undefined : r.assets[0];
    if (a) await send({ uri: a.uri, content_type: a.mimeType ?? (a.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg') });
  }

  // A fresh capture in this session wins over the stored status (it is about to be re-submitted).
  const badge = value ? undefined : status && statusBadge(status, s);
  const onFile = status?.verified_status === 'pending' || status?.verified_status === 'verified';

  return (
    <View style={{ marginBottom: 16 }}>
      <FieldLabel>{label}</FieldLabel>
      {badge ? (
        <View style={{ backgroundColor: badge.bg, borderRadius: 10, padding: 8, marginBottom: 8 }}>
          <Text style={{ fontWeight: '700', color: badge.fg }}>{badge.text}</Text>
          {status?.review_note ? <Text style={{ color: badge.fg, marginTop: 2 }}>{status.review_note}</Text> : null}
        </View>
      ) : null}
      {value ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 8 }}>
          {value.preview && !value.is_pdf
            ? <Image source={{ uri: value.preview }} style={{ width: 72, height: 48, borderRadius: 6, backgroundColor: colors.line }} accessibilityIgnoresInvertColors />
            : <Text style={{ fontSize: 28 }}>📄</Text>}
          <Text style={{ color: colors.parcel, fontWeight: '700' }}>✓ {s.uploaded}</Text>
        </View>
      ) : (
        <Text style={{ color: colors.muted, marginBottom: 8, fontSize: 13 }}>{s.photoHint}</Text>
      )}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Button variant={value || onFile ? 'secondary' : 'primary'} title={busy ? s.uploading : `📷 ${value ? s.retake : s.takePhoto}`} loading={busy} onPress={takePhoto} />
        </View>
        <View style={{ flex: 1 }}>
          <Button variant="secondary" title={s.chooseFile} disabled={busy} onPress={chooseFile} />
        </View>
      </View>
      {failed || error ? <Text style={{ color: colors.danger, marginTop: 4 }}>{failed ?? error}</Text> : null}
    </View>
  );
}

function statusBadge(d: DriverDocument, s: ReturnType<typeof useDriver>['s']) {
  switch (d.verified_status) {
    case 'verified': return { text: `✓ ${s.docVerified}${d.expires_at ? ` · ${d.expires_at}` : ''}`, bg: '#D1FAE5', fg: '#065F46' };
    case 'pending': return { text: `⏳ ${s.docPending}`, bg: colors.warnSoft, fg: '#854D0E' };
    case 'rejected': return { text: `✕ ${s.docRejected}`, bg: colors.dangerSoft, fg: colors.danger };
    default: return undefined;
  }
}
