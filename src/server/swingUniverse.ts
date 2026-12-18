import type { SectorName } from '../shared/types.ts';
import { NIFTY_50_UNIVERSE, type NiftyStockMeta } from './niftyUniverse.ts';

/**
 * Verified Midcap & Growth Swing Leaders (official Upstox NSE_EQ|<ISIN> keys).
 * Combined with Nifty 50 for a 133-stock high-liquidity CNC Swing & Research Universe.
 */
export const SWING_MIDCAP_LEADERS: NiftyStockMeta[] = [
  { symbol: 'CHENNPETRO', name: 'Chennai Petroleum Corp', sector: 'Energy', instrumentKey: 'NSE_EQ|INE178A01016' },
  { symbol: 'RBLBANK', name: 'RBL Bank Limited', sector: 'Banking', instrumentKey: 'NSE_EQ|INE976G01028' },
  { symbol: 'DIXON', name: 'Dixon Technologies', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE935N01020' },
  { symbol: 'CDSL', name: 'Central Depository Services', sector: 'Financials', instrumentKey: 'NSE_EQ|INE736A01011' },
  { symbol: 'HAL', name: 'Hindustan Aeronautics', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE066F01020' },
  { symbol: 'MAZDOCK', name: 'Mazagon Dock Shipbuilders', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE249Z01020' },
  { symbol: 'COCHINSHIP', name: 'Cochin Shipyard', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE704P01025' },
  { symbol: 'KPITTECH', name: 'KPIT Technologies', sector: 'IT', instrumentKey: 'NSE_EQ|INE04I401011' },
  { symbol: 'PERSISTENT', name: 'Persistent Systems', sector: 'IT', instrumentKey: 'NSE_EQ|INE262H01021' },
  { symbol: 'COFORGE', name: 'Coforge Limited', sector: 'IT', instrumentKey: 'NSE_EQ|INE591G01025' },
  { symbol: 'POLYCAB', name: 'Polycab India', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE455K01017' },
  { symbol: 'KEI', name: 'KEI Industries', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE878B01027' },
  { symbol: 'SUZLON', name: 'Suzlon Energy', sector: 'Energy', instrumentKey: 'NSE_EQ|INE040H01021' },
  { symbol: 'IRCTC', name: 'IRCTC Limited', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE335Y01020' },
  { symbol: 'RVNL', name: 'Rail Vikas Nigam', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE415G01027' },
  { symbol: 'IRFC', name: 'Indian Railway Finance Corp', sector: 'Financials', instrumentKey: 'NSE_EQ|INE053F01010' },
  { symbol: 'RECLTD', name: 'REC Limited', sector: 'Financials', instrumentKey: 'NSE_EQ|INE020B01018' },
  { symbol: 'PFC', name: 'Power Finance Corp', sector: 'Financials', instrumentKey: 'NSE_EQ|INE134E01011' },
  { symbol: 'TATAPOWER', name: 'Tata Power Co', sector: 'Energy', instrumentKey: 'NSE_EQ|INE245A01021' },
  { symbol: 'JSWENERGY', name: 'JSW Energy', sector: 'Energy', instrumentKey: 'NSE_EQ|INE121E01018' },
  { symbol: 'MCX', name: 'Multi Commodity Exchange', sector: 'Financials', instrumentKey: 'NSE_EQ|INE745G01043' },
  { symbol: 'BSE', name: 'BSE Limited', sector: 'Financials', instrumentKey: 'NSE_EQ|INE118H01025' },
  { symbol: 'ANGELONE', name: 'Angel One Limited', sector: 'Financials', instrumentKey: 'NSE_EQ|INE732I01021' },
  { symbol: 'CHOLAFIN', name: 'Cholamandalam Inv & Fin', sector: 'Financials', instrumentKey: 'NSE_EQ|INE121A01024' },
  { symbol: 'KALYANKJIL', name: 'Kalyan Jewellers India', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE303R01014' },
  { symbol: 'DIVISLAB', name: 'Divis Laboratories', sector: 'Pharma', instrumentKey: 'NSE_EQ|INE361B01024' },
  { symbol: 'LUPIN', name: 'Lupin Limited', sector: 'Pharma', instrumentKey: 'NSE_EQ|INE326A01037' },
  { symbol: 'AUROPHARMA', name: 'Aurobindo Pharma', sector: 'Pharma', instrumentKey: 'NSE_EQ|INE406A01037' },
  { symbol: 'CUMMINSIND', name: 'Cummins India', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE298A01020' },
  { symbol: 'SIEMENS', name: 'Siemens Limited', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE003A01024' },
  { symbol: 'ABB', name: 'ABB India', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE117A01022' },
  { symbol: 'CGPOWER', name: 'CG Power & Industrial Sol', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE067A01029' },
  { symbol: 'BHEL', name: 'Bharat Heavy Electricals', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE257A01026' },
  { symbol: 'VEDL', name: 'Vedanta Limited', sector: 'Metals', instrumentKey: 'NSE_EQ|INE205A01025' },
  { symbol: 'NMDC', name: 'NMDC Limited', sector: 'Metals', instrumentKey: 'NSE_EQ|INE584A01023' },
  { symbol: 'NATIONALUM', name: 'National Aluminium Co', sector: 'Metals', instrumentKey: 'NSE_EQ|INE139A01034' },
  { symbol: 'NAUKRI', name: 'Info Edge India', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE663F01032' },
  { symbol: 'VBL', name: 'Varun Beverages', sector: 'FMCG', instrumentKey: 'NSE_EQ|INE200M01039' },
  { symbol: 'DLF', name: 'DLF Limited', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE271C01023' },
  { symbol: 'GODREJPROP', name: 'Godrej Properties', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE484J01027' },
  { symbol: 'LODHA', name: 'Macrotech Developers', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE670K01029' },
  { symbol: 'PRESTIGE', name: 'Prestige Estates Projects', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE811K01011' },
  { symbol: 'INDUSTOWER', name: 'Indus Towers', sector: 'Telecom', instrumentKey: 'NSE_EQ|INE121J01017' },
  { symbol: 'DMART', name: 'Avenue Supermarts', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE192R01011' },
  { symbol: 'MUTHOOTFIN', name: 'Muthoot Finance', sector: 'Financials', instrumentKey: 'NSE_EQ|INE414G01012' },
  { symbol: 'VOLTAS', name: 'Voltas Limited', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE226A01021' },
  { symbol: 'OBEROIRLTY', name: 'Oberoi Realty', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE093I01010' },
  { symbol: 'FEDERALBNK', name: 'Federal Bank', sector: 'Banking', instrumentKey: 'NSE_EQ|INE171A01029' },
  { symbol: 'IDFCFIRSTB', name: 'IDFC First Bank', sector: 'Banking', instrumentKey: 'NSE_EQ|INE092T01019' },
  { symbol: 'AUBANK', name: 'AU Small Finance Bank', sector: 'Banking', instrumentKey: 'NSE_EQ|INE949L01017' },
  { symbol: 'BANDHANBNK', name: 'Bandhan Bank', sector: 'Banking', instrumentKey: 'NSE_EQ|INE545U01014' },
  { symbol: 'CANBK', name: 'Canara Bank', sector: 'Banking', instrumentKey: 'NSE_EQ|INE476A01022' },
  { symbol: 'BANKBARODA', name: 'Bank of Baroda', sector: 'Banking', instrumentKey: 'NSE_EQ|INE028A01039' },
  { symbol: 'PNB', name: 'Punjab National Bank', sector: 'Banking', instrumentKey: 'NSE_EQ|INE160A01022' },
  { symbol: 'ASHOKLEY', name: 'Ashok Leyland', sector: 'Auto', instrumentKey: 'NSE_EQ|INE208A01029' },
  { symbol: 'MOTHERSON', name: 'Samvardhana Motherson', sector: 'Auto', instrumentKey: 'NSE_EQ|INE775A01035' },
  { symbol: 'EXIDEIND', name: 'Exide Industries', sector: 'Auto', instrumentKey: 'NSE_EQ|INE302A01020' },
  { symbol: 'ESCORTS', name: 'Escorts Kubota', sector: 'Auto', instrumentKey: 'NSE_EQ|INE042A01014' },
  { symbol: 'SONACOMS', name: 'Sona BLW Precision', sector: 'Auto', instrumentKey: 'NSE_EQ|INE073K01018' },
  { symbol: 'PIIND', name: 'PI Industries', sector: 'FMCG', instrumentKey: 'NSE_EQ|INE603J01030' },
  { symbol: 'UPL', name: 'UPL Limited', sector: 'FMCG', instrumentKey: 'NSE_EQ|INE628A01036' },
  { symbol: 'DEEPAKNTR', name: 'Deepak Nitrite', sector: 'Metals', instrumentKey: 'NSE_EQ|INE288B01029' },
  { symbol: 'SRF', name: 'SRF Limited', sector: 'Metals', instrumentKey: 'NSE_EQ|INE647A01010' },
  { symbol: 'TATACHEM', name: 'Tata Chemicals', sector: 'Metals', instrumentKey: 'NSE_EQ|INE092A01019' },
  { symbol: 'TATAELXSI', name: 'Tata Elxsi', sector: 'IT', instrumentKey: 'NSE_EQ|INE670A01012' },
  { symbol: 'MPHASIS', name: 'Mphasis Limited', sector: 'IT', instrumentKey: 'NSE_EQ|INE356A01018' },
  { symbol: 'LTTS', name: 'L&T Technology Services', sector: 'IT', instrumentKey: 'NSE_EQ|INE010V01017' },
  { symbol: 'OFSS', name: 'Oracle Financial Services', sector: 'IT', instrumentKey: 'NSE_EQ|INE881D01027' },
  { symbol: 'CONCOR', name: 'Container Corp of India', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE111A01025' },
  { symbol: 'GMRAIRPORT', name: 'GMR Airports', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE776C01039' },
  { symbol: 'ADANIGREEN', name: 'Adani Green Energy', sector: 'Energy', instrumentKey: 'NSE_EQ|INE364U01010' },
  { symbol: 'ADANIENSOL', name: 'Adani Energy Solutions', sector: 'Energy', instrumentKey: 'NSE_EQ|INE931S01010' },
  { symbol: 'PETRONET', name: 'Petronet LNG', sector: 'Energy', instrumentKey: 'NSE_EQ|INE347G01014' },
  { symbol: 'GAIL', name: 'GAIL India', sector: 'Energy', instrumentKey: 'NSE_EQ|INE129A01019' },
  { symbol: 'IOC', name: 'Indian Oil Corp', sector: 'Energy', instrumentKey: 'NSE_EQ|INE242A01010' },
  { symbol: 'BPCL', name: 'Bharat Petroleum Corp', sector: 'Energy', instrumentKey: 'NSE_EQ|INE029A01011' },
  { symbol: 'TATACOMM', name: 'Tata Communications', sector: 'Telecom', instrumentKey: 'NSE_EQ|INE151A01013' },
  { symbol: 'PVRINOX', name: 'PVR INOX Limited', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE191H01014' },
  { symbol: 'JUBLFOOD', name: 'Jubilant FoodWorks', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE797F01020' },
  { symbol: 'ABCAPITAL', name: 'Aditya Birla Capital', sector: 'Financials', instrumentKey: 'NSE_EQ|INE674K01013' },
];

const seen = new Set<string>();
export const SWING_UNIVERSE: NiftyStockMeta[] = [];
for (const item of [...NIFTY_50_UNIVERSE, ...SWING_MIDCAP_LEADERS]) {
  if (!seen.has(item.symbol)) {
    seen.add(item.symbol);
    SWING_UNIVERSE.push(item);
  }
}

export function lookupSwingSector(symbol: string): SectorName {
  const upper = symbol.toUpperCase();
  return SWING_UNIVERSE.find((u) => u.symbol === upper)?.sector || 'Banking';
}
