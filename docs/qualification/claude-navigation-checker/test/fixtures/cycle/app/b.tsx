import { useEffect } from 'react';
import { router } from 'expo-router';
export default function B() { useEffect(() => { router.replace('/a'); }, []); return null; }
