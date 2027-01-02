const ONE: Readonly<Record<string, string>> = {
  Trips: 'Trip', Followers: 'Follower', Countries: 'Country', Cities: 'City', Stamps: 'Stamp', Postcards: 'Postcard',
};

/** The word under a number: "1 Country", "2 Countries". */
export const countWord = (n: number | string, label: string): string => (String(n) === '1' ? ONE[label] ?? label : label);
