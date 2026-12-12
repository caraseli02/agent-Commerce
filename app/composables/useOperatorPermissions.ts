import { fetchOperatorMe } from '~/composables/api/operator';
import { useAuthStore } from '~/store/authStore';
import { readCustomerAccountClaims } from '~/utils/sessionToken';
import type { OperatorPermission } from '~~/types/inventory';

let inFlightToken: string | null = null;
let inFlightPromise: Promise<void> | null = null;

export function useOperatorPermissions() {
  const authStore = useAuthStore();
  const operatorPermissions = useState<OperatorPermission[]>('operator-permissions', () => []);
  const operatorPermissionsToken = useState<string | null>('operator-permissions-token', () => null);

  const syncOperatorPermissions = async (tokenValue?: string | null) => {
    const normalized = tokenValue ? String(tokenValue) : null;
    if (!readCustomerAccountClaims(normalized)) {
      operatorPermissions.value = [];
      operatorPermissionsToken.value = null;
      return;
    }

    if (operatorPermissionsToken.value === normalized) {
      return;
    }

    if (inFlightToken === normalized && inFlightPromise) {
      await inFlightPromise;
      return;
    }

    inFlightToken = normalized;
    inFlightPromise = (async () => {
      try {
        const response = await fetchOperatorMe();
        if (authStore.getToken() === normalized) {
          operatorPermissions.value = response.data?.permissions ?? [];
          operatorPermissionsToken.value = normalized;
        }
      } catch {
        if (authStore.getToken() === normalized) {
          operatorPermissions.value = [];
          operatorPermissionsToken.value = normalized;
        }
      } finally {
        if (inFlightToken === normalized) {
          inFlightToken = null;
          inFlightPromise = null;
        }
      }
    })();

    await inFlightPromise;
  };

  return {
    operatorPermissions,
    syncOperatorPermissions,
  };
}
