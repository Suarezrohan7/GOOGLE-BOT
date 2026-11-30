import type { SectorName } from '../shared/types.ts';

export interface NiftyStockMeta {
  symbol: string;
  name: string;
  sector: SectorName;
  instrumentKey: string;
}

/**
 * Verified Nifty 50 Liquid Constituents with official Upstox v2/v3 NSE_EQ|<ISIN> instrument keys.
 */
export const NIFTY_50_UNIVERSE: NiftyStockMeta[] = [
  { symbol: 'RELIANCE', name: 'Reliance Industries', sector: 'Energy', instrumentKey: 'NSE_EQ|INE002A01018' },
  { symbol: 'HDFCBANK', name: 'HDFC Bank Ltd', sector: 'Banking', instrumentKey: 'NSE_EQ|INE040A01034' },
  { symbol: 'ICICIBANK', name: 'ICICI Bank Ltd', sector: 'Banking', instrumentKey: 'NSE_EQ|INE090A01021' },
  { symbol: 'SBIN', name: 'State Bank of India', sector: 'Banking', instrumentKey: 'NSE_EQ|INE062A01020' },
  { symbol: 'AXISBANK', name: 'Axis Bank Ltd', sector: 'Banking', instrumentKey: 'NSE_EQ|INE238A01034' },
  { symbol: 'KOTAKBANK', name: 'Kotak Mahindra Bank', sector: 'Banking', instrumentKey: 'NSE_EQ|INE237A01036' },
  { symbol: 'INFY', name: 'Infosys Ltd', sector: 'IT', instrumentKey: 'NSE_EQ|INE009A01021' },
  { symbol: 'TCS', name: 'Tata Consultancy', sector: 'IT', instrumentKey: 'NSE_EQ|INE467B01029' },
  { symbol: 'HCLTECH', name: 'HCL Technologies', sector: 'IT', instrumentKey: 'NSE_EQ|INE860A01027' },
  { symbol: 'WIPRO', name: 'Wipro Limited', sector: 'IT', instrumentKey: 'NSE_EQ|INE075A01022' },
  { symbol: 'TECHM', name: 'Tech Mahindra', sector: 'IT', instrumentKey: 'NSE_EQ|INE669C01036' },
  { symbol: 'BHARTIARTL', name: 'Bharti Airtel', sector: 'Telecom', instrumentKey: 'NSE_EQ|INE397D01024' },
  { symbol: 'LT', name: 'Larsen & Toubro', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE018A01030' },
  { symbol: 'BEL', name: 'Bharat Electronics', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE263A01024' },
  { symbol: 'ADANIPORTS', name: 'Adani Ports & SEZ', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE742F01042' },
  { symbol: 'ULTRACEMCO', name: 'UltraTech Cement', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE481G01011' },
  { symbol: 'GRASIM', name: 'Grasim Industries', sector: 'CapitalGoods', instrumentKey: 'NSE_EQ|INE047A01021' },
  { symbol: 'SUNPHARMA', name: 'Sun Pharma Ind', sector: 'Pharma', instrumentKey: 'NSE_EQ|INE044A01036' },
  { symbol: 'CIPLA', name: 'Cipla Limited', sector: 'Pharma', instrumentKey: 'NSE_EQ|INE059A01026' },
  { symbol: 'DRREDDY', name: "Dr. Reddy's Labs", sector: 'Pharma', instrumentKey: 'NSE_EQ|INE089A01031' },
  { symbol: 'APOLLOHOSP', name: 'Apollo Hospitals', sector: 'Pharma', instrumentKey: 'NSE_EQ|INE437A01024' },
  { symbol: 'MAXHEALTH', name: 'Max Healthcare Inst', sector: 'Pharma', instrumentKey: 'NSE_EQ|INE027H01010' },
  { symbol: 'ITC', name: 'ITC Limited', sector: 'FMCG', instrumentKey: 'NSE_EQ|INE154A01025' },
  { symbol: 'HINDUNILVR', name: 'Hindustan Unilever', sector: 'FMCG', instrumentKey: 'NSE_EQ|INE030A01027' },
  { symbol: 'TATACONSUM', name: 'Tata Consumer Prod', sector: 'FMCG', instrumentKey: 'NSE_EQ|INE192A01025' },
  { symbol: 'NESTLEIND', name: 'Nestle India', sector: 'FMCG', instrumentKey: 'NSE_EQ|INE239A01024' },
  { symbol: 'BAJFINANCE', name: 'Bajaj Finance', sector: 'Financials', instrumentKey: 'NSE_EQ|INE296A01032' },
  { symbol: 'BAJAJFINSV', name: 'Bajaj Finserv', sector: 'Financials', instrumentKey: 'NSE_EQ|INE918I01026' },
  { symbol: 'JIOFIN', name: 'Jio Financial Serv', sector: 'Financials', instrumentKey: 'NSE_EQ|INE758E01017' },
  { symbol: 'SHRIRAMFIN', name: 'Shriram Finance', sector: 'Financials', instrumentKey: 'NSE_EQ|INE721A01047' },
  { symbol: 'HDFCLIFE', name: 'HDFC Life Insurance', sector: 'Financials', instrumentKey: 'NSE_EQ|INE795G01014' },
  { symbol: 'SBILIFE', name: 'SBI Life Insurance', sector: 'Financials', instrumentKey: 'NSE_EQ|INE123W01016' },
  { symbol: 'NTPC', name: 'NTPC Limited', sector: 'Energy', instrumentKey: 'NSE_EQ|INE733E01010' },
  { symbol: 'POWERGRID', name: 'Power Grid Corp', sector: 'Energy', instrumentKey: 'NSE_EQ|INE752E01010' },
  { symbol: 'ONGC', name: 'Oil & Natural Gas', sector: 'Energy', instrumentKey: 'NSE_EQ|INE213A01029' },
  { symbol: 'COALINDIA', name: 'Coal India Limited', sector: 'Energy', instrumentKey: 'NSE_EQ|INE522F01014' },
  { symbol: 'TATASTEEL', name: 'Tata Steel Limited', sector: 'Metals', instrumentKey: 'NSE_EQ|INE081A01020' },
  { symbol: 'JSWSTEEL', name: 'JSW Steel Limited', sector: 'Metals', instrumentKey: 'NSE_EQ|INE019A01038' },
  { symbol: 'HINDALCO', name: 'Hindalco Industries', sector: 'Metals', instrumentKey: 'NSE_EQ|INE038A01020' },
  { symbol: 'ADANIENT', name: 'Adani Enterprises', sector: 'Metals', instrumentKey: 'NSE_EQ|INE423A01024' },
  { symbol: 'M&M', name: 'Mahindra & Mahindra', sector: 'Auto', instrumentKey: 'NSE_EQ|INE101A01026' },
  { symbol: 'MARUTI', name: 'Maruti Suzuki India', sector: 'Auto', instrumentKey: 'NSE_EQ|INE585B01010' },
  { symbol: 'BAJAJ-AUTO', name: 'Bajaj Auto Limited', sector: 'Auto', instrumentKey: 'NSE_EQ|INE917I01010' },
  { symbol: 'EICHERMOT', name: 'Eicher Motors', sector: 'Auto', instrumentKey: 'NSE_EQ|INE066A01021' },
  { symbol: 'TMPV', name: 'Tata Motors PV', sector: 'Auto', instrumentKey: 'NSE_EQ|INE155A01022' },
  { symbol: 'TITAN', name: 'Titan Company Ltd', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE280A01028' },
  { symbol: 'ASIANPAINT', name: 'Asian Paints Ltd', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE021A01026' },
  { symbol: 'TRENT', name: 'Trent Limited', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE849A01020' },
  { symbol: 'ETERNAL', name: 'Eternal (Zomato)', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE758T01015' },
  { symbol: 'INDIGO', name: 'InterGlobe Aviation', sector: 'Consumer', instrumentKey: 'NSE_EQ|INE646L01027' },
];

export const NIFTY_SECTOR_PAIRS: Record<string, string> = {
  HDFCBANK: 'ICICIBANK',
  ICICIBANK: 'HDFCBANK',
  SBIN: 'AXISBANK',
  AXISBANK: 'SBIN',
  INFY: 'TCS',
  TCS: 'INFY',
  HCLTECH: 'TECHM',
  TECHM: 'HCLTECH',
  TATASTEEL: 'JSWSTEEL',
  JSWSTEEL: 'TATASTEEL',
  SUNPHARMA: 'CIPLA',
  CIPLA: 'SUNPHARMA',
  NTPC: 'POWERGRID',
  POWERGRID: 'NTPC',
  HDFCLIFE: 'SBILIFE',
  SBILIFE: 'HDFCLIFE',
  BAJFINANCE: 'SHRIRAMFIN',
  SHRIRAMFIN: 'BAJFINANCE',
  ONGC: 'COALINDIA',
  COALINDIA: 'ONGC',
};
