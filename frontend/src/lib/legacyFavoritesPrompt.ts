/** 旧版手机留下、还没决定要不要同步到账号的收藏。只有手机登录账号后才有。 */
export interface LegacyFavoritesSource {
  list: () => Promise<Array<{ id: string; title: string }>>;
  decide: (noteIds: string[], add: boolean) => Promise<void>;
}

let source: LegacyFavoritesSource | null = null;

export const setLegacyFavoritesSource = (next: LegacyFavoritesSource | null): void => { source = next; };
export const getLegacyFavoritesSource = (): LegacyFavoritesSource | null => source;
