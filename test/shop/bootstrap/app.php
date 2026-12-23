<?php
use Illuminate\Foundation\Application;

return Application::configure(basePath: dirname(__DIR__))
    ->withMiddleware(function ($middleware) {
        $middleware->alias(['token' => \App\Http\Middleware\CheckToken::class]);
    })->create();
