import { router } from 'expo-router';
export const historyBack = () => (router.canGoBack() ? router.back() : router.replace('/events'));
