export function filterListRows<T>(rows: readonly T[], search: string, fields: readonly (keyof T | ((row: T) => unknown))[]): readonly T[] {
    const query = search.trim().toLowerCase();
    if (!query) return rows;

    return rows.filter(row => fields.some(field => {
        const value = typeof field === "function" ? field(row) : row[field];
        return String(value ?? "").toLowerCase().includes(query);
    }));
}
