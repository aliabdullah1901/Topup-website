export enum ReceiptType {
  REDEEM_CART = 'REDEEM_CART',
  TRANSACTION_DETAILS_SG = 'TRANSACTION_DETAILS_SG',
  ORDER_CARD_SG = 'ORDER_CARD_SG',
}

export type ProductReceiptType = 'NONE' | ReceiptType;

export type ExportScale = 1 | 2 | 3;

export interface ReceiptRenderData {
  type: ReceiptType;
  orderNumber: string;
  formattedTime: string;
  paymentMethod: string;
  status: string;
  productLabel: string;
  ucReward: string;
  rewardsText?: string;
  vipPoints: string;
  accountId: string;
  username: string;
  gameTitle: string;
  redeemPrice: string;
}

export interface ReceiptOrderPayload {
  type: ReceiptType;
  orderNumber: string;
  completedAt: string;
  playerId: string;
  playerName: string;
  packageName: string;
  ucAmount: number;
  gameTitle: string;
  vipPoints?: number | null;
}

export interface ReceiptTypeOption {
  value: ProductReceiptType;
  label: string;
  shortLabel: string;
  prefix: string;
  description: string;
}

export const PRODUCT_RECEIPT_TYPE_OPTIONS: ReceiptTypeOption[] = [
  {
    value: 'NONE',
    label: 'No Receipt',
    shortLabel: 'None',
    prefix: 'Off',
    description: 'Do not offer a receipt button on completed orders.',
  },
  {
    value: ReceiptType.REDEEM_CART,
    label: 'Redeem (CART)',
    shortLabel: 'Redeem',
    prefix: 'CART1001-...',
    description: 'ORDER DETAILS · Payment: redeem · Price & Feedback footer.',
  },
  {
    value: ReceiptType.TRANSACTION_DETAILS_SG,
    label: 'Transaction (SG)',
    shortLabel: 'Transaction',
    prefix: 'SG...',
    description: 'Transaction Details · Payment: Razer Gold · UnKnown Cash.',
  },
  {
    value: ReceiptType.ORDER_CARD_SG,
    label: 'Card / Prime (SG)',
    shortLabel: 'Card / Prime',
    prefix: 'SG...',
    description: 'ORDER DETAILS · Card payment · No Rewards (Prime/packs).',
  },
];

export function getReceiptTypeLabel(type?: string | null): string {
  switch (type) {
    case ReceiptType.REDEEM_CART:
      return 'Redeem (CART)';
    case ReceiptType.TRANSACTION_DETAILS_SG:
      return 'Transaction (SG)';
    case ReceiptType.ORDER_CARD_SG:
      return 'Card / Prime (SG)';
    default:
      return 'None';
  }
}
