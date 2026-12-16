/**
 * TtsQuotaGuard — formerly checked the user's membership plan before
 * allowing /tts/synthesize, throwing 402 (Payment Required) on failure.
 *
 * Temporary fix: allow any authenticated user through. The membership
 * check was based on User.role only (admin => PREMIUM, everyone else
 * => FREE with ttsEnabled=false), so non-admin accounts — even paid
 * VIP members — always got 402. JwtAuthGuard still enforces login.
 *
 * TODO: re-enable quota checks once membership is unified with VipMember.
 */
import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';

@Injectable()
export class TtsQuotaGuard implements CanActivate {
  canActivate(_context: ExecutionContext): boolean {
    // Authentication is already enforced by JwtAuthGuard.
    return true;
  }
}
