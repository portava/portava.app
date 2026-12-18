import { Redirect } from 'expo-router';
import { useSession } from '../src/session';
export default function C() { const s = useSession(); if (s.ready) return <Redirect href="/d" />; return null; }
