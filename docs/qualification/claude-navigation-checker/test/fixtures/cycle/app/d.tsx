import { Redirect } from 'expo-router';
import { useSession } from '../src/session';
export default function D() { const s = useSession(); return s.ready ? null : <Redirect href="/c" />; }
