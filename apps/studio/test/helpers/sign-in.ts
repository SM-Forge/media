import type {
  AccountAction,
  ChannelAccounts,
  PostingPlatform,
  SignInAttempt,
} from "@media/schema";

interface Studio {
  signIn(platform: PostingPlatform, only: boolean): Promise<SignInAttempt>;
  changeAccounts(id: string, input: AccountAction): Promise<ChannelAccounts>;
}

/** The two steps of the owner: a sign-in, and the choice of what it brought. */
export async function connectAccounts(
  studio: Studio,
  id: string,
  {
    platform = "instagram",
    choice = 0,
    instagramOnly = false,
    pictures = {},
  }: {
    platform?: PostingPlatform;
    choice?: number;
    instagramOnly?: boolean;
    pictures?: Partial<Record<PostingPlatform, string>>;
  } = {},
): Promise<ChannelAccounts> {
  const { id: signIn } = await studio.signIn(platform, instagramOnly);
  return studio.changeAccounts(id, {
    action: "connect",
    signIn,
    choice,
    pictures,
  });
}
