import { router } from 'expo-router';
function Inner(props: { onOpen: (href: string) => void }) { return <b onClick={() => props.onOpen('/events')} />; }
function Outer(props: { onOpen: (href: string) => void }) { return <Inner {...props} />; }
export const SpreadProps = () => <Outer onOpen={(href) => router.push(href)} />;
