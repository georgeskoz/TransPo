import { Image, Text, View } from 'react-native';
import { NAVY, colors } from '@transpo/ui';

const MARK = require('../assets/images/transpo-mark.png');
/** Pro Taxi's own wordmark (from www.protaxi.ca) on its yellow. */
const PRO_TAXI = require('../assets/images/pro-taxi-logo.png');
import type { Brand, Locale } from '@transpo/client';

/** The logo set in the portal, else the one built into the app (Pro Taxi, TransPo), else initials on the brand colour. */
export function BrandLogo({ brand, size = 40 }: { brand: Pick<Brand, 'name' | 'logo_url' | 'color'>; size?: number }) {
  if (brand.logo_url) {
    return <Image source={{ uri: brand.logo_url }} style={{ width: size, height: size, borderRadius: size / 5 }} accessibilityLabel={brand.name} />;
  }
  if (brand.name === 'Pro Taxi') {
    return <Image source={PRO_TAXI} style={{ width: size, height: size, borderRadius: size / 5 }} accessibilityLabel={brand.name} />;
  }
  if (brand.name === 'TransPo') {
    return (
      <View accessibilityLabel="TransPo" style={{ width: size, height: size, borderRadius: size / 5, backgroundColor: NAVY, alignItems: 'center', justifyContent: 'center' }}>
        <Image source={MARK} style={{ width: size * 0.8, height: size * 0.8 }} />
      </View>
    );
  }
  const initials = brand.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  return (
    <View
      accessibilityLabel={brand.name}
      style={{ width: size, height: size, borderRadius: size / 5, backgroundColor: brand.color ?? colors.brand, alignItems: 'center', justifyContent: 'center' }}
    >
      <Text style={{ color: brand.color ? colors.ink : '#fff', fontWeight: '900', fontSize: size * 0.42 }}>{initials}</Text>
    </View>
  );
}

/**
 * The market's name at the top of the app: "Pro Taxi" with "Propulsé par TransPo" under it in
 * Quebec, TransPo elsewhere. `large` for the sign-in screen, compact for screen headers.
 */
export function BrandHeader({ brand, locale, large = false }: { brand: Brand; locale: Locale; large?: boolean }) {
  const powered = locale === 'en' ? brand.powered_by_en : brand.powered_by_fr;
  const tagline = locale === 'en' ? brand.tagline_en : brand.tagline_fr;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: large ? 14 : 10, marginBottom: large ? 18 : 0 }}>
      <BrandLogo brand={brand} size={large ? 56 : 32} />
      <View>
        <Text style={{ fontSize: large ? 26 : 18, fontWeight: '800', color: colors.ink }}>{brand.name}</Text>
        {large && tagline ? <Text style={{ color: colors.muted, fontSize: 14 }}>{tagline}</Text> : null}
        {powered ? <Text style={{ color: colors.muted, fontSize: large ? 13 : 11, fontWeight: '600' }}>{powered}</Text> : null}
      </View>
    </View>
  );
}

/**
 * Brand block for the dark band of the sign-in and sign-up screens: the market's logo and name
 * (Pro Taxi in Quebec), its tagline, and "Powered by TransPo" with the TransPo mark.
 */
export function AuthHero({ brand, locale, compact = false }: { brand: Brand; locale: Locale; compact?: boolean }) {
  const powered = locale === 'en' ? brand.powered_by_en : brand.powered_by_fr;
  const tagline = locale === 'en' ? brand.tagline_en : brand.tagline_fr;
  return (
    <View style={{ alignItems: 'center', gap: 10 }}>
      <View style={{ shadowColor: '#000', shadowOpacity: 0.35, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 8 }}>
        <BrandLogo brand={brand} size={compact ? 60 : 84} />
      </View>
      <Text style={{ color: '#fff', fontSize: compact ? 26 : 32, fontWeight: '900', letterSpacing: -0.5, marginTop: compact ? 0 : 6 }}>{brand.name}</Text>
      {tagline && !compact ? <Text style={{ color: 'rgba(255,255,255,0.72)', fontSize: 16 }}>{tagline}</Text> : null}
      {powered ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 999, paddingVertical: 5, paddingHorizontal: 12 }}>
          <Image source={MARK} style={{ width: 18, height: 18 }} accessibilityIgnoresInvertColors />
          <Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 13, fontWeight: '700' }}>{powered}</Text>
        </View>
      ) : null}
    </View>
  );
}
