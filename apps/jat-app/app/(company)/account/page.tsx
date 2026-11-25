import { redirect } from 'next/navigation';

export default function AccountLegacyRedirectPage() {
  redirect('/company/account');
}
