<?php
namespace App\Providers;

use App\Contracts\SalesRepository;
use App\Models\Product;
use App\Models\User;
use App\Observers\ProductObserver;
use App\Repositories\EloquentSales;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\ServiceProvider;

class AppServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->app->bind(SalesRepository::class, EloquentSales::class);
    }

    public function boot(): void
    {
        Product::observe(ProductObserver::class);
        Gate::define('admin', fn (User $user) => str_ends_with($user->email, '@shop.example'));
    }
}
