export function launcherTabWrapIndex(count, activeIndex, backwards) {
    if (count <= 0) return null;
    if (activeIndex < 0) return backwards ? count - 1 : 0;
    if (backwards && activeIndex === 0) return count - 1;
    if (!backwards && activeIndex === count - 1) return 0;
    return null;
}
