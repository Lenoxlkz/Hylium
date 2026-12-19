export interface CountryCode {
  name: string;
  code: string;
  flag: string;
  region: 'LATAM' | 'Norteamérica' | 'Europa' | 'Asia' | 'Oceanía' | 'África';
}

export const COUNTRY_CODES: CountryCode[] = [
  // LATAM
  { name: 'Costa Rica', code: '+506', flag: '🇨🇷', region: 'LATAM' },
  { name: 'México', code: '+52', flag: '🇲🇽', region: 'LATAM' },
  { name: 'Colombia', code: '+57', flag: '🇨🇴', region: 'LATAM' },
  { name: 'Argentina', code: '+54', flag: '🇦🇷', region: 'LATAM' },
  { name: 'Chile', code: '+56', flag: '🇨🇱', region: 'LATAM' },
  { name: 'Perú', code: '+51', flag: '🇵🇪', region: 'LATAM' },
  { name: 'Venezuela', code: '+58', flag: '🇻🇪', region: 'LATAM' },
  { name: 'Ecuador', code: '+593', flag: '🇪🇨', region: 'LATAM' },
  { name: 'Guatemala', code: '+502', flag: '🇬🇹', region: 'LATAM' },
  { name: 'Honduras', code: '+504', flag: '🇭🇳', region: 'LATAM' },
  { name: 'El Salvador', code: '+503', flag: '🇸🇻', region: 'LATAM' },
  { name: 'Nicaragua', code: '+505', flag: '🇳🇮', region: 'LATAM' },
  { name: 'Panamá', code: '+507', flag: '🇵🇦', region: 'LATAM' },
  { name: 'República Dominicana', code: '+1', flag: '🇩🇴', region: 'LATAM' },
  { name: 'Puerto Rico', code: '+1', flag: '🇵🇷', region: 'LATAM' },
  { name: 'Uruguay', code: '+598', flag: '🇺🇾', region: 'LATAM' },
  { name: 'Paraguay', code: '+595', flag: '🇵🇾', region: 'LATAM' },
  { name: 'Bolivia', code: '+591', flag: '🇧🇴', region: 'LATAM' },
  { name: 'Brasil', code: '+55', flag: '🇧🇷', region: 'LATAM' },
  { name: 'Cuba', code: '+53', flag: '🇨🇺', region: 'LATAM' },

  // Norteamérica
  { name: 'Estados Unidos', code: '+1', flag: '🇺🇸', region: 'Norteamérica' },
  { name: 'Canadá', code: '+1', flag: '🇨🇦', region: 'Norteamérica' },

  // Europa
  { name: 'España', code: '+34', flag: '🇪🇸', region: 'Europa' },
  { name: 'Reino Unido', code: '+44', flag: '🇬🇧', region: 'Europa' },
  { name: 'Francia', code: '+33', flag: '🇫🇷', region: 'Europa' },
  { name: 'Alemania', code: '+49', flag: '🇩🇪', region: 'Europa' },
  { name: 'Italia', code: '+39', flag: '🇮🇹', region: 'Europa' },
  { name: 'Portugal', code: '+351', flag: '🇵🇹', region: 'Europa' },
  { name: 'Países Bajos', code: '+31', flag: '🇳🇱', region: 'Europa' },
  { name: 'Bélgica', code: '+32', flag: '🇧🇪', region: 'Europa' },
  { name: 'Suiza', code: '+41', flag: '🇨🇭', region: 'Europa' },
  { name: 'Austria', code: '+43', flag: '🇦🇹', region: 'Europa' },
  { name: 'Suecia', code: '+46', flag: '🇸🇪', region: 'Europa' },
  { name: 'Noruega', code: '+47', flag: '🇳🇴', region: 'Europa' },
  { name: 'Dinamarca', code: '+45', flag: '🇩🇰', region: 'Europa' },
  { name: 'Finlandia', code: '+358', flag: '🇫🇮', region: 'Europa' },
  { name: 'Irlanda', code: '+353', flag: '🇮🇪', region: 'Europa' },
  { name: 'Polonia', code: '+48', flag: '🇵🇱', region: 'Europa' },
  { name: 'República Checa', code: '+420', flag: '🇨🇿', region: 'Europa' },
  { name: 'Rumania', code: '+40', flag: '🇷🇴', region: 'Europa' },
  { name: 'Grecia', code: '+30', flag: '🇬🇷', region: 'Europa' },
  { name: 'Hungría', code: '+36', flag: '🇭🇺', region: 'Europa' },
  { name: 'Ucrania', code: '+380', flag: '🇺🇦', region: 'Europa' },
  { name: 'Turquía', code: '+90', flag: '🇹🇷', region: 'Europa' },
  { name: 'Croacia', code: '+385', flag: '🇭🇷', region: 'Europa' },
  { name: 'Eslovaquia', code: '+421', flag: '🇸🇰', region: 'Europa' },
  { name: 'Bulgaria', code: '+359', flag: '🇧🇬', region: 'Europa' },
  { name: 'Serbia', code: '+381', flag: '🇷🇸', region: 'Europa' },
  { name: 'Rusia', code: '+7', flag: '🇷🇺', region: 'Europa' },

  // Asia
  { name: 'Japón', code: '+81', flag: '🇯🇵', region: 'Asia' },
  { name: 'Corea del Sur', code: '+82', flag: '🇰🇷', region: 'Asia' },
  { name: 'China', code: '+86', flag: '🇨🇳', region: 'Asia' },
  { name: 'India', code: '+91', flag: '🇮🇳', region: 'Asia' },
  { name: 'Indonesia', code: '+62', flag: '🇮🇩', region: 'Asia' },
  { name: 'Filipinas', code: '+63', flag: '🇵🇭', region: 'Asia' },
  { name: 'Vietnam', code: '+84', flag: '🇻🇳', region: 'Asia' },
  { name: 'Tailandia', code: '+66', flag: '🇹🇭', region: 'Asia' },
  { name: 'Malasia', code: '+60', flag: '🇲🇾', region: 'Asia' },
  { name: 'Singapur', code: '+65', flag: '🇸🇬', region: 'Asia' },
  { name: 'Taiwán', code: '+886', flag: '🇹🇼', region: 'Asia' },
  { name: 'Hong Kong', code: '+852', flag: '🇭🇰', region: 'Asia' },
  { name: 'Pakistán', code: '+92', flag: '🇵🇰', region: 'Asia' },
  { name: 'Bangladés', code: '+880', flag: '🇧🇩', region: 'Asia' },
  { name: 'Emiratos Árabes Unidos', code: '+971', flag: '🇦🇪', region: 'Asia' },
  { name: 'Arabia Saudita', code: '+966', flag: '🇸🇦', region: 'Asia' },
  { name: 'Israel', code: '+972', flag: '🇮🇱', region: 'Asia' },
  { name: 'Catar', code: '+974', flag: '🇶🇦', region: 'Asia' },

  // Oceanía
  { name: 'Australia', code: '+61', flag: '🇦🇺', region: 'Oceanía' },
  { name: 'Nueva Zelanda', code: '+64', flag: '🇳🇿', region: 'Oceanía' },

  // África
  { name: 'Sudáfrica', code: '+27', flag: '🇿🇦', region: 'África' },
  { name: 'Egipto', code: '+20', flag: '🇪🇬', region: 'África' },
  { name: 'Marruecos', code: '+212', flag: '🇲🇦', region: 'África' },
  { name: 'Nigeria', code: '+234', flag: '🇳🇬', region: 'África' },
  { name: 'Kenia', code: '+254', flag: '🇰🇪', region: 'África' },
];


/**
 * Country Phone formatting patterns where '#' represents a digit.
 * Formats match WhatsApp Web spacing conventions.
 */
export const PHONE_FORMAT_PATTERNS: Record<string, string> = {
  // Costa Rica: 8 digits grouped in 4 4 (e.g. 6283 3399)
  '+506': '#### ####',

  // Spain: 9 digits grouped in 3 2 2 2 (e.g. 612 34 56 78)
  '+34': '### ## ## ##',

  // Venezuela: 10 digits formatted as area code + hyphen + 7 digits (e.g. 412-1234567)
  '+58': '###-#######',

  // Mexico: 10 digits grouped in 3 3 4 (e.g. 555 123 4567)
  '+52': '### ### ####',

  // USA / Canada / Dominican Rep / Puerto Rico: 10 digits grouped in 3 3 4 (e.g. 234 567 8901)
  '+1': '### ### ####',

  // Colombia: 10 digits grouped in 3 3 4 (e.g. 310 123 4567)
  '+57': '### ### ####',

  // Argentina: 10 digits grouped in 3 3 4 (e.g. 112 345 6789)
  '+54': '### ### ####',

  // Chile: 9 digits grouped in 3 3 3 (e.g. 912 345 678)
  '+56': '### ### ###',

  // Peru: 9 digits grouped in 3 3 3 (e.g. 912 345 678)
  '+51': '### ### ###',

  // Ecuador: 9 digits grouped in 3 3 3 (e.g. 991 234 567)
  '+593': '### ### ###',

  // Guatemala: 8 digits grouped in 4 4 (e.g. 1234 5678)
  '+502': '#### ####',

  // Honduras: 8 digits grouped in 4 4 (e.g. 1234 5678)
  '+504': '#### ####',

  // El Salvador: 8 digits grouped in 4 4 (e.g. 1234 5678)
  '+503': '#### ####',

  // Nicaragua: 8 digits grouped in 4 4 (e.g. 1234 5678)
  '+505': '#### ####',

  // Panama: 8 digits grouped in 4 4 (e.g. 1234 5678)
  '+507': '#### ####',

  // Uruguay: 9 digits grouped in 3 3 3 (e.g. 912 345 678)
  '+598': '### ### ###',

  // Paraguay: 9 digits grouped in 3 3 3 (e.g. 981 123 456)
  '+595': '### ### ###',

  // Bolivia: 8 digits grouped in 4 4 (e.g. 7123 4567)
  '+591': '#### ####',

  // Brazil: 11 digits grouped in 2 5 4 (e.g. 11 91234 5678)
  '+55': '## ##### ####',

  // Cuba: 8 digits grouped in 4 4 (e.g. 5123 4567)
  '+53': '#### ####',

  // United Kingdom: 10 digits grouped in 4 3 3 (e.g. 7123 456 789)
  '+44': '#### ### ###',

  // France: 9 digits grouped in 1 2 2 2 2 (e.g. 6 12 34 56 78)
  '+33': '# ## ## ## ##',

  // Germany: 10-11 digits grouped in 3 4 4 (e.g. 151 1234 5678)
  '+49': '### #### ####',

  // Italy: 10 digits grouped in 3 3 4 (e.g. 312 345 6789)
  '+39': '### ### ####',

  // Portugal: 9 digits grouped in 3 3 3 (e.g. 912 345 678)
  '+351': '### ### ###',

  // Netherlands: 9 digits (e.g. 6 1234 5678)
  '+31': '# #### ####',

  // Belgium: 9 digits (e.g. 470 12 34 56)
  '+32': '### ## ## ##',

  // Switzerland: 9 digits (e.g. 79 123 45 67)
  '+41': '## ### ## ##',

  // Austria: 10 digits (e.g. 664 123 4567)
  '+43': '### ### ####',

  // Sweden: 9 digits (e.g. 70 123 45 67)
  '+46': '## ### ## ##',

  // Norway: 8 digits (e.g. 412 34 567)
  '+47': '### ## ###',

  // Denmark: 8 digits (e.g. 21 34 56 78)
  '+45': '## ## ## ##',

  // Finland: 9 digits (e.g. 40 123 4567)
  '+358': '## ### ####',

  // Ireland: 9 digits (e.g. 85 123 4567)
  '+353': '## ### ####',

  // Poland: 9 digits (e.g. 512 345 678)
  '+48': '### ### ###',

  // Czech Republic: 9 digits (e.g. 601 123 456)
  '+420': '### ### ###',

  // Romania: 9 digits (e.g. 712 345 678)
  '+40': '### ### ###',

  // Greece: 10 digits (e.g. 691 234 5678)
  '+30': '### ### ####',

  // Hungary: 9 digits (e.g. 20 123 4567)
  '+36': '## ### ####',

  // Ukraine: 9 digits (e.g. 50 123 4567)
  '+380': '## ### ####',

  // Turkey: 10 digits (e.g. 512 345 6789)
  '+90': '### ### ####',

  // Croatia: 9 digits (e.g. 91 123 4567)
  '+385': '## ### ####',

  // Slovakia: 9 digits (e.g. 912 345 678)
  '+421': '### ### ###',

  // Japan: 10 digits (e.g. 90 1234 5678)
  '+81': '## #### ####',

  // South Korea: 10 digits (e.g. 10 1234 5678)
  '+82': '## #### ####',

  // China: 11 digits (e.g. 138 1234 5678)
  '+86': '### #### ####',

  // India: 10 digits (e.g. 98765 43210)
  '+91': '##### #####',

  // Indonesia: 10-11 digits (e.g. 812 3456 7890)
  '+62': '### #### ####',

  // Philippines: 10 digits (e.g. 912 345 6789)
  '+63': '### ### ####',

  // Vietnam: 9 digits (e.g. 91 234 5678)
  '+84': '## ### ####',

  // Thailand: 9 digits (e.g. 81 234 5678)
  '+66': '## ### ####',

  // Malaysia: 9-10 digits (e.g. 12 345 6789)
  '+60': '## ### ####',

  // Singapore: 8 digits (e.g. 8123 4567)
  '+65': '#### ####',

  // Taiwan: 9 digits (e.g. 912 345 678)
  '+886': '### ### ###',

  // Hong Kong: 8 digits (e.g. 9123 4567)
  '+852': '#### ####',

  // Pakistan: 10 digits (e.g. 300 1234567)
  '+92': '### #######',

  // Bangladesh: 10 digits (e.g. 1712 345678)
  '+880': '#### ######',

  // UAE: 9 digits (e.g. 50 123 4567)
  '+971': '## ### ####',

  // Saudi Arabia: 9 digits (e.g. 50 123 4567)
  '+966': '## ### ####',

  // Israel: 9 digits (e.g. 50 123 4567)
  '+972': '## ### ####',

  // Qatar: 8 digits (e.g. 3312 3456)
  '+974': '#### ####',

  // Australia: 9 digits (e.g. 412 345 678)
  '+61': '### ### ###',

  // New Zealand: 9 digits (e.g. 21 123 4567)
  '+64': '## ### ####',
};

/**
 * Format raw digits into a spaced phone representation according to country pattern
 */
export function formatDigitsByPattern(digits: string, pattern?: string): string {
  const cleanDigits = digits.replace(/\D/g, '');
  if (!cleanDigits) return '';

  if (!pattern) {
    // Default sensible grouping for unknown countries
    if (cleanDigits.length <= 4) return cleanDigits;
    if (cleanDigits.length <= 8) {
      return `${cleanDigits.slice(0, 4)} ${cleanDigits.slice(4)}`;
    }
    if (cleanDigits.length <= 10) {
      return `${cleanDigits.slice(0, 3)} ${cleanDigits.slice(3, 6)} ${cleanDigits.slice(6)}`;
    }
    return `${cleanDigits.slice(0, 4)} ${cleanDigits.slice(4, 8)} ${cleanDigits.slice(8)}`;
  }

  let result = '';
  let digitIndex = 0;

  for (let i = 0; i < pattern.length; i++) {
    if (digitIndex >= cleanDigits.length) break;

    const char = pattern[i];
    if (char === '#') {
      result += cleanDigits[digitIndex];
      digitIndex++;
    } else {
      result += char;
    }
  }

  // If there are leftover digits beyond the pattern, append them with a space
  if (digitIndex < cleanDigits.length) {
    result += ' ' + cleanDigits.slice(digitIndex);
  }

  return result;
}

/**
 * Detect country code ONLY when user has included the '+' symbol (e.g. "+50662833399", "+34 612 34 56 78")
 * Returns the country whose code matches the longest prefix, and the remaining national digits.
 * If '+' is present but no known country matches, returns country: null so the manual search can be shown.
 */
export function detectCountryFromPlusInput(
  rawInput: string,
  countryList: CountryCode[] = COUNTRY_CODES,
  currentCountry?: CountryCode
): {
  hasPlus: boolean;
  country: CountryCode | null;
  nationalDigits: string;
  searchedPrefix: string;
} | null {
  if (!rawInput.includes('+')) {
    // Normal typing: DO NOT intercept digits without '+'
    return null;
  }

  const plusIndex = rawInput.indexOf('+');
  const textAfterPlus = rawInput.slice(plusIndex + 1);
  const cleanAfterPlus = textAfterPlus.replace(/\D/g, '');

  if (!cleanAfterPlus) {
    // Just '+' entered: user wants to choose an international code
    return {
      hasPlus: true,
      country: null,
      nationalDigits: '',
      searchedPrefix: '',
    };
  }

  // If current country already matches the prefix after '+', keep it
  if (currentCountry) {
    const currNumeric = currentCountry.code.replace(/\D/g, '');
    if (cleanAfterPlus.startsWith(currNumeric)) {
      return {
        hasPlus: true,
        country: currentCountry,
        nationalDigits: cleanAfterPlus.slice(currNumeric.length),
        searchedPrefix: currNumeric,
      };
    }
  }

  // Sort countries by descending length of numeric code (+506 before +50, +1 last)
  // For tied code lengths, prioritize canonical countries (e.g. Estados Unidos for +1)
  const sortedCountries = [...countryList].sort((a, b) => {
    const codeA = a.code.replace(/\D/g, '');
    const codeB = b.code.replace(/\D/g, '');
    if (codeB.length !== codeA.length) {
      return codeB.length - codeA.length;
    }
    if (a.code === '+1' && a.name === 'Estados Unidos') return -1;
    if (b.code === '+1' && b.name === 'Estados Unidos') return 1;
    return 0;
  });

  for (const country of sortedCountries) {
    const numericPrefix = country.code.replace(/\D/g, '');
    if (cleanAfterPlus.startsWith(numericPrefix)) {
      const remainingDigits = cleanAfterPlus.slice(numericPrefix.length);
      return {
        hasPlus: true,
        country,
        nationalDigits: remainingDigits,
        searchedPrefix: numericPrefix,
      };
    }
  }

  // Entered '+' with numbers, but code was not recognized: open manual search
  return {
    hasPlus: true,
    country: null,
    nationalDigits: cleanAfterPlus,
    searchedPrefix: cleanAfterPlus.slice(0, 4),
  };
}

/**
 * Format full phone for WhatsApp Web display: e.g. "+506 6283 3399"
 */
export function formatFullWhatsAppPhone(countryPrefix: string, rawDigits: string): string {
  const cleanPrefix = countryPrefix.startsWith('+') ? countryPrefix : `+${countryPrefix}`;
  const pattern = PHONE_FORMAT_PATTERNS[cleanPrefix];
  const formattedDigits = formatDigitsByPattern(rawDigits, pattern);
  return formattedDigits ? `${cleanPrefix} ${formattedDigits}` : cleanPrefix;
}
