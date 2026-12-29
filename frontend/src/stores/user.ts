import { defineStore } from 'pinia'
import { ref } from 'vue'
import { adminApi } from '@/api/admin'
import type { AdminUser } from '@/api/admin'
import type {
  PasskeyAuthenticationResponseJSON,
  PasskeyRequestOptionsJSON,
} from '@/utils/passkey'

export type LoginStepOutcome =
  | { mfaRequired: false }
  | {
      mfaRequired: true
      challengeId: string
      publicKey: PasskeyRequestOptionsJSON
    }

export const useUserStore = defineStore('user', () => {
  const authenticated = ref(false)
  const user = ref<AdminUser | null>(null)
  let sessionRequest: Promise<boolean> | null = null

  const login = async (username: string, password: string): Promise<LoginStepOutcome> => {
    const res = await adminApi.login({ username, password })
    if (res.code === 200 && res.data) {
      if (res.data.mfa_required) {
        return {
          mfaRequired: true,
          challengeId: res.data.challenge_id,
          publicKey: res.data.public_key,
        }
      }
      authenticated.value = true
      user.value = res.data.user
      return { mfaRequired: false }
    }
    throw new Error(res.message)
  }

  const loginWithPasskey = async (
    challengeId: string,
    credential: PasskeyAuthenticationResponseJSON,
  ) => {
    const res = await adminApi.verifyPasskeyLogin({
      challenge_id: challengeId,
      credential,
    })
    if (res.code === 200) {
      authenticated.value = true
      user.value = res.data.user
      return true
    }
    throw new Error(res.message)
  }

  const verifyMfaWithPasskey = async (
    challengeId: string,
    credential: PasskeyAuthenticationResponseJSON,
  ) => {
    const res = await adminApi.verifyPasskeyMfa({
      challenge_id: challengeId,
      credential,
    })
    if (res.code === 200) {
      authenticated.value = true
      user.value = res.data.user
      return true
    }
    throw new Error(res.message)
  }

  const checkSession = async (): Promise<boolean> => {
    if (authenticated.value) return true
    if (sessionRequest) return sessionRequest

    sessionRequest = (async () => {
      try {
        const res = await adminApi.getSession()
        authenticated.value = res.code === 200
        user.value = authenticated.value ? res.data.user : null
        return authenticated.value
      } catch {
        authenticated.value = false
        user.value = null
        return false
      } finally {
        sessionRequest = null
      }
    })()
    return sessionRequest
  }

  const logout = async (): Promise<boolean> => {
    let serverLoggedOut = true
    try {
      await adminApi.logout()
    } catch {
      serverLoggedOut = false
    } finally {
      authenticated.value = false
      user.value = null
    }
    return serverLoggedOut
  }

  return {
    authenticated,
    user,
    login,
    loginWithPasskey,
    verifyMfaWithPasskey,
    checkSession,
    logout,
  }
})
