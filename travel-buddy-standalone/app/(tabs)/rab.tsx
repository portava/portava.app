import React from 'react';
import RentABuddyLanding from '../(rent-a-buddy)/index';
import { RentABuddyGate } from '../../src/components/rentBuddy/RentABuddyGate';
import { useBottomInset } from '../../src/hooks/useBottomInset';

export default function RentABuddyTab() {
  const bottomInset = useBottomInset();
  return <RentABuddyGate tabBottomInset={bottomInset}><RentABuddyLanding tabBottomInset={bottomInset} /></RentABuddyGate>;
}
