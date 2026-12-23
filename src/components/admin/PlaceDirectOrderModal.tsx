import type { AdminPackage } from '../../types/portal';
import { CustomerOrderModal } from '../CustomerOrderModal';

interface PlaceDirectOrderModalProps {
  open: boolean;
  packages: AdminPackage[];
  initialPackage?: AdminPackage | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

/**
 * Thin Admin wrapper that reuses the exact CustomerOrderModal in `admin-direct` mode
 * (preserving 100-ID bulk list, paste-to-list, ID check, quantity stepper, and mobile bottom sheet).
 */
export function PlaceDirectOrderModal({
  open,
  packages,
  initialPackage = null,
  onClose,
  onSuccess,
  onError,
}: PlaceDirectOrderModalProps) {
  return (
    <CustomerOrderModal
      open={open}
      mode="admin-direct"
      pkg={initialPackage}
      packages={packages}
      onClose={onClose}
      onNotify={(tone, text) => {
        if (tone === 'success') onSuccess(text);
        else onError(text);
      }}
      onAdminOrderPlaced={(message) => {
        onSuccess(message);
      }}
    />
  );
}
