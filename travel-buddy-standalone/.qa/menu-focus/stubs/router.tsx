import React from 'react';
import { createNavigationContainerRef, StackActions, useRoute } from '@react-navigation/native';
export { useFocusEffect, useNavigation } from '@react-navigation/native';
export const navRef = createNavigationContainerRef<any>();
const to = (p: any) => String(p?.pathname ?? p) === '/(rent-a-buddy)/' ? 'BuddyHome' : 'Next';
const nav = { push: (p: any) => navRef.dispatch(StackActions.push(to(p))), replace: (p: any) => navRef.dispatch(StackActions.replace(to(p), p?.params)),
  navigate: (p: any) => navRef.dispatch(StackActions.push(to(p))), back: () => navRef.goBack(), canGoBack: () => navRef.canGoBack(), setParams() {} };
export const router = nav; export const useRouter = () => nav;
export const useLocalSearchParams = () => (useRoute().params ?? {}) as any;
export const usePathname = () => '/'; export const useSegments = () => [];
export const Link = ({ children }: any) => <>{children}</>;
