import { ReceiptOrderPayload, ReceiptRenderData, ReceiptType } from '../types/receipt';

const DEFAULT_CARD_PAYMENT = 'Credit/ Debit/ Prepaid Card';
const DEFAULT_CARD_REWARDS = 'No Rewards';

export interface DerivedRewardResult {
  ucReward: string;
  vipPoints: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatReceiptTimestamp(type: ReceiptType, date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours24 = date.getHours();
  const minutes = pad2(date.getMinutes());
  const seconds = pad2(date.getSeconds());

  if (type === ReceiptType.REDEEM_CART || type === ReceiptType.ORDER_CARD_SG) {
    const period = hours24 >= 12 ? 'PM' : 'AM';
    const hours12 = hours24 % 12 || 12;
    return `${month}/${day}/${year}, ${hours12}:${minutes}:${seconds} ${period}`;
  }

  return `${year}/${pad2(month)}/${pad2(day)} ${pad2(hours24)}:${minutes}:${seconds}`;
}

export function calculateVipPoints(ucAmount: number): number {
  const safeUc = Math.max(0, Math.floor(ucAmount));
  if (safeUc <= 0) return 0;
  switch (safeUc) {
    case 60:
      return 10;
    case 300:
      return 100;
    case 600:
      return 200;
    case 1500:
      return 500;
    case 3000:
      return 1000;
    case 6000:
      return 2000;
    default:
      if (safeUc < 300) {
        return Math.max(1, Math.floor((safeUc * 10) / 60));
      }
      return Math.floor((safeUc * 100) / 300);
  }
}

export function calculateRewardsAndVip(ucAmount: number): DerivedRewardResult {
  const safeUc = Math.max(0, Math.floor(ucAmount));
  const vipPoints = calculateVipPoints(safeUc);
  let ucReward = '';
  if (safeUc <= 60) {
    ucReward = '';
  } else if (safeUc === 300) {
    ucReward = '25';
  } else if (safeUc === 600) {
    ucReward = '60';
  } else if (safeUc === 1500) {
    ucReward = '300';
  } else if (safeUc === 3000) {
    ucReward = '850';
  } else if (safeUc === 6000) {
    ucReward = '2100';
  } else {
    ucReward = String(Math.max(1, Math.floor(safeUc / 12)));
  }
  return { ucReward, vipPoints };
}

export function buildReceiptRenderData(payload: ReceiptOrderPayload): ReceiptRenderData {
  const completedDate = new Date(payload.completedAt);
  const safeDate = Number.isNaN(completedDate.getTime()) ? new Date() : completedDate;
  const formattedTime = formatReceiptTimestamp(payload.type, safeDate);
  const safeUc = Math.max(0, Math.floor(Number(payload.ucAmount) || 0));
  const derived = calculateRewardsAndVip(safeUc);
  const gameTitle = String(payload.gameTitle || '').trim() || 'PUBG MOBILE';
  const orderNumber = String(payload.orderNumber || '').trim();
  const packageName = String(payload.packageName || '').trim();
  const playerId = String(payload.playerId || '').trim();
  const playerName = String(payload.playerName || '').trim();

  if (payload.type === ReceiptType.REDEEM_CART) {
    return {
      type: payload.type,
      orderNumber,
      formattedTime,
      paymentMethod: 'redeem',
      status: 'Success',
      productLabel: 'UC',
      ucReward: derived.ucReward,
      vipPoints: `x${derived.vipPoints}`,
      accountId: playerId,
      username: playerName,
      gameTitle,
      redeemPrice: String(safeUc || 0),
    };
  }

  if (payload.type === ReceiptType.ORDER_CARD_SG) {
    const cardVip =
      typeof payload.vipPoints === 'number' && payload.vipPoints > 0
        ? `x${Math.floor(payload.vipPoints)}`
        : '';
    return {
      type: payload.type,
      orderNumber,
      formattedTime,
      paymentMethod: DEFAULT_CARD_PAYMENT,
      status: 'Success',
      productLabel: packageName || 'Prime (1 Month)',
      ucReward: '',
      rewardsText: DEFAULT_CARD_REWARDS,
      vipPoints: cardVip,
      accountId: playerId,
      username: playerName,
      gameTitle,
      redeemPrice: '',
    };
  }

  return {
    type: payload.type,
    orderNumber,
    formattedTime,
    paymentMethod: 'Razer Gold',
    status: 'Success',
    productLabel: safeUc > 0 ? `${safeUc} UnKnown Cash` : packageName || '0 UnKnown Cash',
    ucReward: derived.ucReward,
    vipPoints: `x${derived.vipPoints}`,
    accountId: playerId,
    username: playerName,
    gameTitle,
    redeemPrice: '',
  };
}

export function buildReceiptFileName(orderNumber: string): string {
  const sanitized = orderNumber
    .replace(/^-+/, '')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 40);
  return `${sanitized || 'receipt'}.png`;
}
