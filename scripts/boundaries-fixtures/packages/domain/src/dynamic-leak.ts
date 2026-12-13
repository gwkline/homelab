// violation: dynamic imports must obey package boundaries too
export const loadApi = () => import("@homelab/api/machines");
