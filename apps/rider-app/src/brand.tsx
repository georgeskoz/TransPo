import { Image, Text, View } from 'react-native';
import { colors } from '@transpo/ui';
import type { Brand, Locale } from '@transpo/client';

/** The brand's logo, or its initials on the brand colour until a logo is uploaded. */
export function BrandLogo({ brand, size = 40 }: { brand: Pick<Brand, 'name' | 'logo_url' | 'color'>; size?: number }) {
  if (brand.logo_url) {
    return <Image source={{ uri: brand.logo_url }} style={{ width: size, height: size, borderRadius: size / 5 }} accessibilityLabel={brand.name} />;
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
