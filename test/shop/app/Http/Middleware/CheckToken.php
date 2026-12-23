<?php
namespace App\Http\Middleware;

use Closure;
use Illuminate\Support\Facades\DB;

class CheckToken
{
    public function handle($request, Closure $next)
    {
        if (! DB::table('sessions')->where('token', $request->bearerToken())->exists()) {
            return response()->json(['message' => 'Sign in first'], 401);
        }

        return $next($request);
    }
}
