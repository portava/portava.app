// One instance per mounted screen, account epoch and read type. Sibling
// effects run together. A refresh after any await (including a completed
// write) must start a new read even when the first request is still pending.
export function shareCardRead<T>(load: (trip: string) => Promise<T>, _readFor?: string) { // whose read it is: a new one gives a new reader, also in the compiled app
  const reads = new Map<string, Promise<T>>();
  return (trip: string): Promise<T> => {
    const current = reads.get(trip);
    if (current) return current;
    const result = load(trip);
    reads.set(trip, result);
    void Promise.resolve().then(() => { reads.delete(trip); });
    return result;
  };
}
