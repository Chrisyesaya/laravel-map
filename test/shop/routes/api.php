<?php
use App\Http\Controllers\{AuthController, OrderController, ProductController};
use App\Http\Controllers\ReportController;
use App\Http\Controllers\SalesSummary;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;

Route::post('/login', [AuthController::class, 'login']);
Route::apiResource('products', ProductController::class)->except(['destroy']);

Route::middleware('auth:sanctum')->group(function () {
    Route::prefix('orders')->controller(OrderController::class)->group(function () {
        Route::get('/', 'index');
        Route::post('/', 'store');
        Route::get('/{order}', 'show');
        Route::patch('/{order}/pay', 'pay');
        Route::delete('/{order}', 'destroy');
    });
    Route::delete('products/{product:slug}', [ProductController::class, 'destroy'])->middleware('can:admin');
});

Route::get('/summary', SalesSummary::class);
Route::get('/reports/top', [ReportController::class, 'top']);
Route::get('/reports/{table}', [ReportController::class, 'any']);
Route::get('/health', fn () => ['ok' => DB::table('users')->count() >= 0]);

Route::get('/legacy', [\App\Http\Controllers\LegacyController::class, 'index'])->middleware('token');
Route::patch('/legacy/{id}', [\App\Http\Controllers\LegacyController::class, 'update']);
Route::get('/legacy/totals', [\App\Http\Controllers\LegacyController::class, 'totals']);
