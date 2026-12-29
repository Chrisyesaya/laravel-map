<?php
use App\Http\Controllers\{BoardController, InvoiceController, OwnerController, PetController, ReportController, VisitController};
use Illuminate\Support\Facades\Route;

Route::get('pets/search', [PetController::class, 'search']);
Route::apiResource('pets', PetController::class)->except('store');
Route::post('pets/{pet}/allergies', [OwnerController::class, 'allergy']);

Route::get('visits', [VisitController::class, 'index']);
Route::post('visits', [VisitController::class, 'store']);
Route::post('visits/{visit}/finish', [VisitController::class, 'finish']);
Route::patch('visits/{id}', [VisitController::class, 'reschedule']);
Route::delete('visits/{visit}', [VisitController::class, 'destroy']);

Route::controller(InvoiceController::class)->prefix('invoices')->group(function () {
    Route::get('/', 'index');
    Route::get('late', 'late');
    Route::post('{invoice}/pay', 'pay');
});

Route::prefix('reports')->controller(ReportController::class)->group(function () {
    Route::get('income', 'income');
    Route::get('medicines', 'medicines');
    Route::get('vets', 'vets');
    Route::get('branches', 'branches');
    Route::get('contacts', 'contacts');
    Route::get('shortages', 'shortages');
    Route::get('partners', 'partners');
});

Route::post('owners', [OwnerController::class, 'store']);
Route::put('owners/{owner}', [OwnerController::class, 'update']);
Route::get('owners/{owner}/pets', [OwnerController::class, 'pets']);
Route::post('owners/{owner}/merge', [OwnerController::class, 'merge']);

Route::prefix('board')->controller(BoardController::class)->group(function () {
    Route::get('busy', 'busy');
    Route::get('owners', 'owners');
    Route::get('filter', 'filter');
    Route::get('agenda', 'agenda');
    Route::post('restock', 'restock');
    Route::post('void/{id}', 'void');
    Route::get('ages', 'ages');
    Route::get('debts', 'debts');
    Route::post('expire', 'expire');
    Route::get('vets/{vet}', 'vet');
    Route::put('pets/{pet}/allergies', 'replace');
});
